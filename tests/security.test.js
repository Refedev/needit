const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: ioClient } = require('socket.io-client');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');
const { pool } = require('../db/database');

describe('Needit Security Tests', () => {
    let baseUrl;
    let alice;
    let bob;
    let charlie;
    let bobPostId;

    before(async () => {
        const ctx = await setupSuite();
        baseUrl = ctx.baseUrl;
        alice = await registerAndLogin('alice_sec');
        bob = await registerAndLogin('bob_sec');
        charlie = await registerAndLogin('charlie_sec');

        const postRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${bob.token}`)
            .send({
                title: 'Bob Security Test Post',
                content: '<p>Clean initial content</p>'
            });
        assert.equal(postRes.status, 201);
        bobPostId = postRes.body.id;
    });

    after(async () => {
        await teardownSuite();
    });

    it('sanitizes stored XSS in post rich text content', async () => {
        const res = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({
                title: 'XSS Test',
                content: '<p>Merhaba</p><script>alert("xss")</script><img src=x onerror=alert(1)><a href="javascript:alert(2)">bad</a><a href="https://example.com">good</a>'
            });
        assert.equal(res.status, 201);

        const getRes = await request(app).get(`/api/posts/${res.body.id}`);
        assert.equal(getRes.status, 200);
        assert.equal(getRes.body.content.includes('<script'), false);
        assert.equal(getRes.body.content.includes('onerror'), false);
        assert.equal(getRes.body.content.includes('javascript:'), false);
        assert.equal(getRes.body.content.includes('https://example.com'), true);
    });

    it('blocks negative/zero award cost manipulation and enforces server catalog price using coins', async () => {
        // Fresh user Charlie starts with 0 karma and 0 coins; Alice earned 25 coins from İlk Gönderi (still < 50)
        const charlieMe = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${charlie.token}`);
        assert.equal(charlieMe.status, 200);
        assert.equal(charlieMe.body.karma, 0);
        assert.equal(charlieMe.body.coins, 0);

        const meBefore = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(meBefore.status, 200);
        assert.equal(meBefore.body.karma, 0);
        assert.equal(meBefore.body.coins, 25);

        const insufficientRes = await request(app)
            .post(`/api/posts/${bobPostId}/award`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ awardType: 'Gümüş', cost: -999999, useInventory: false });
        assert.equal(insufficientRes.status, 400);

        const badAward = await request(app)
            .post(`/api/posts/${bobPostId}/award`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ awardType: 'FakeAward', cost: -999999 });
        assert.equal(badAward.status, 400);

        // Grant Alice 200 coins; even if client sends cost: -999999, server MUST deduct 50 coins and NEVER touch karma!
        await pool.query('UPDATE users SET coins = 200 WHERE id = $1', [alice.user.id]);
        const res = await request(app)
            .post(`/api/posts/${bobPostId}/award`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ awardType: 'Gümüş', cost: -999999, useInventory: false });
        assert.equal(res.status, 200);
        assert.equal(res.body.remainingCoins, 150);

        // Self-award must be rejected
        const selfRes = await request(app)
            .post(`/api/posts/${bobPostId}/award`)
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ awardType: 'Gümüş', useInventory: false });
        assert.equal(selfRes.status, 400);
    });

    it('rejects invalid voteType values on posts and comments', async () => {
        for (const badVote of [999999, 0, 'up', 2, -5]) {
            const res = await request(app)
                .post(`/api/posts/${bobPostId}/vote`)
                .set('Authorization', `Bearer ${alice.token}`)
                .send({ voteType: badVote });
            assert.equal(res.status, 400);
        }

        const commRes = await request(app)
            .post(`/api/comments/${bobPostId}`)
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ content: 'Valid comment' });
        assert.equal(commRes.status, 201);

        const badCommVote = await request(app)
            .post(`/api/comments/${commRes.body.id}/vote`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ voteType: 100 });
        assert.equal(badCommVote.status, 400);
    });

    it('rejects unauthenticated and invalid-token Socket.IO connections and isolates DM rooms', async () => {
        await assert.rejects(
            () =>
                new Promise((resolve, reject) => {
                    const s = ioClient(baseUrl, { transports: ['websocket'], reconnection: false });
                    s.on('connect', () => {
                        s.close();
                        resolve();
                    });
                    s.on('connect_error', (err) => {
                        s.close();
                        reject(err);
                    });
                })
        );

        await assert.rejects(
            () =>
                new Promise((resolve, reject) => {
                    const s = ioClient(baseUrl, {
                        auth: { token: 'invalid.jwt.token' },
                        transports: ['websocket'],
                        reconnection: false
                    });
                    s.on('connect', () => {
                        s.close();
                        resolve();
                    });
                    s.on('connect_error', (err) => {
                        s.close();
                        reject(err);
                    });
                })
        );

        // Charlie connects with valid token, tries to spoof 'join' into Bob's room, should NOT receive Alice -> Bob DM
        const bobSocket = ioClient(baseUrl, { auth: { token: bob.token }, transports: ['websocket'], reconnection: false });
        const charlieSocket = ioClient(baseUrl, { auth: { token: charlie.token }, transports: ['websocket'], reconnection: false });

        await Promise.all([
            new Promise((r) => bobSocket.on('connect', r)),
            new Promise((r) => charlieSocket.on('connect', r))
        ]);

        charlieSocket.emit('join', bob.user.id);
        let charlieSnooped = false;
        charlieSocket.on('receive_message', () => {
            charlieSnooped = true;
        });

        const bobReceived = new Promise((resolve) => {
            bobSocket.once('receive_message', (msg) => resolve(msg));
        });

        const dmRes = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ receiverId: bob.user.id, content: 'Gizli mesaj' });
        assert.equal(dmRes.status, 201);

        const received = await bobReceived;
        assert.equal(received.content, 'Gizli mesaj');

        await new Promise((r) => setTimeout(r, 150));
        assert.equal(charlieSnooped, false);

        bobSocket.close();
        charlieSocket.close();
    });

    it('rejects javascript: and non-whitelisted avatar URLs', async () => {
        const res1 = await request(app)
            .post('/api/auth/avatar')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ avatarUrl: 'javascript:alert(1)' });
        assert.equal(res1.status, 400);

        const res2 = await request(app)
            .post('/api/auth/avatar')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ avatarUrl: 'https://evil.example.com/payload.png' });
        assert.equal(res2.status, 400);
    });

    it('returns 400 JSON for non-integer ID parameters instead of 500', async () => {
        const p = await request(app).get('/api/posts/abc');
        assert.equal(p.status, 400);

        const c = await request(app).get('/api/comments/notanid');
        assert.equal(c.status, 400);

        const d = await request(app)
            .get('/api/dm/history/xyz')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(d.status, 400);
    });

    it('enforces 401 auth guards and 403 ownership guards', async () => {
        const noAuth = await request(app).post('/api/posts').send({ title: 'No auth', content: 'Hi' });
        assert.equal(noAuth.status, 401);

        const editOther = await request(app)
            .put(`/api/posts/${bobPostId}`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ content: 'Hacked' });
        assert.equal(editOther.status, 403);

        const delOther = await request(app)
            .delete(`/api/posts/${bobPostId}`)
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(delOther.status, 403);
    });

    it('configures trust proxy safely for X-Forwarded-For behind reverse proxies', async () => {
        assert.equal(app.get('trust proxy'), 1);
        const res = await request(app)
            .get('/api/health')
            .set('X-Forwarded-For', '203.0.113.42');
        assert.equal(res.status, 200);
        assert.equal(res.body.status, 'ok');
    });
});
