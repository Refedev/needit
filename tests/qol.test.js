const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: ioClient } = require('socket.io-client');
const { pool } = require('../db/database');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');

describe('Needit Quality-of-Life (QoL) Features Tests', () => {
    let baseUrl;
    let userA;
    let userB;

    before(async () => {
        const ctx = await setupSuite();
        baseUrl = ctx.baseUrl;
        userA = await registerAndLogin('qol_user_a');
        userB = await registerAndLogin('qol_user_b');
    });

    after(async () => {
        await teardownSuite();
    });

    it('checks community slug availability before /:name route and enforces reserved slugs', async () => {
        const shortRes = await request(app).get('/api/communities/available?name=ab');
        assert.equal(shortRes.status, 200);
        assert.equal(shortRes.body.available, false);

        const badChars = await request(app).get('/api/communities/available?name=bad-slug!');
        assert.equal(badChars.status, 200);
        assert.equal(badChars.body.available, false);

        for (const reserved of ['all', 'available', 'admin']) {
            const res = await request(app).get(`/api/communities/available?name=${reserved}`);
            assert.equal(res.status, 200);
            assert.equal(res.body.available, false);
        }

        const freshRes = await request(app).get('/api/communities/available?name=oyun_dev_tr');
        assert.equal(freshRes.status, 200);
        assert.equal(freshRes.body.available, true);

        const created = await request(app)
            .post('/api/communities')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({
                name: 'oyun_dev_tr',
                display_name: 'Oyun Geliştirme',
                description: 'QoL test topluluğu'
            });
        assert.equal(created.status, 201);

        const takenRes = await request(app).get('/api/communities/available?name=oyun_dev_tr');
        assert.equal(takenRes.status, 200);
        assert.equal(takenRes.body.available, false);
    });

    it('emits live new_post Socket.IO event when a post is published', async () => {
        const sock = ioClient(baseUrl, {
            auth: { token: userB.token },
            transports: ['websocket'],
            reconnection: false
        });

        try {
            await new Promise((resolve, reject) => {
                sock.on('connect', resolve);
                sock.on('connect_error', reject);
            });

            const eventPromise = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Timed out waiting for new_post event')), 4000);
                sock.once('new_post', (payload) => {
                    clearTimeout(timer);
                    resolve(payload);
                });
            });

            const postRes = await request(app)
                .post('/api/posts')
                .set('Authorization', `Bearer ${userA.token}`)
                .send({
                    title: 'Canlı akış bildirimi testi',
                    content: 'Yeni gönderi canlı soket olayı üretmeli.'
                });
            assert.equal(postRes.status, 201);

            const payload = await eventPromise;
            assert.equal(Number(payload.id), Number(postRes.body.id));
            assert.equal(Number(payload.user_id), Number(userA.user.id));
        } finally {
            sock.close();
        }
    });

    it('enforces karma and account age eligibility for creating communities', async () => {
        const prevKarma = process.env.COMMUNITY_MIN_KARMA;
        const prevAge = process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS;
        process.env.COMMUNITY_MIN_KARMA = '50';
        process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS = '7';

        try {
            const eligBefore = await request(app)
                .get('/api/communities/eligibility')
                .set('Authorization', `Bearer ${userB.token}`);
            assert.equal(eligBefore.status, 200);
            assert.equal(eligBefore.body.eligible, false);
            assert.equal(eligBefore.body.minKarma, 50);
            assert.equal(eligBefore.body.minAccountAgeDays, 7);
            assert.equal(eligBefore.body.karmaOk, false);
            assert.equal(eligBefore.body.ageOk, false);

            const denied = await request(app)
                .post('/api/communities')
                .set('Authorization', `Bearer ${userB.token}`)
                .send({
                    name: 'gated_comm_test',
                    display_name: 'Kilitli Topluluk',
                    description: 'Karma ve yaş kontrolü'
                });
            assert.equal(denied.status, 403);

            await pool.query(
                `UPDATE users SET karma = 65, created_at = NOW() - INTERVAL '10 days' WHERE id = $1`,
                [userB.user.id]
            );

            const eligAfter = await request(app)
                .get('/api/communities/eligibility')
                .set('Authorization', `Bearer ${userB.token}`);
            assert.equal(eligAfter.status, 200);
            assert.equal(eligAfter.body.eligible, true);
            assert.equal(eligAfter.body.karmaOk, true);
            assert.equal(eligAfter.body.ageOk, true);

            const allowed = await request(app)
                .post('/api/communities')
                .set('Authorization', `Bearer ${userB.token}`)
                .send({
                    name: 'gated_comm_test',
                    display_name: 'Kilidi Açılan Topluluk',
                    description: 'Koşullar sağlanınca açılmalı'
                });
            assert.equal(allowed.status, 201);
            assert.equal(allowed.body.name, 'gated_comm_test');
        } finally {
            if (prevKarma === undefined) delete process.env.COMMUNITY_MIN_KARMA;
            else process.env.COMMUNITY_MIN_KARMA = prevKarma;
            if (prevAge === undefined) delete process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS;
            else process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS = prevAge;
        }
    });

    it('supports quick type filters (media, link), saved feed, and active discussions endpoint', async () => {
        const linkPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({
                title: 'Bağlantı filtresi testi',
                content: 'İçerik',
                link_url: 'https://example.com/haber'
            });
        assert.equal(linkPost.status, 201);

        const textPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({
                title: 'Yorumlu tartışma gönderisi',
                content: 'Tartışma metni'
            });
        assert.equal(textPost.status, 201);

        const c1 = await request(app)
            .post(`/api/comments/${textPost.body.id}`)
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ content: 'İlk yorum' });
        assert.equal(c1.status, 201);

        const c2 = await request(app)
            .post(`/api/comments/${textPost.body.id}`)
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ content: 'İkinci yorum' });
        assert.equal(c2.status, 201);

        const linkList = await request(app).get('/api/posts?type=link');
        assert.equal(linkList.status, 200);
        assert.ok(linkList.body.posts.some((p) => p.id === linkPost.body.id));
        assert.ok(!linkList.body.posts.some((p) => p.id === textPost.body.id));

        const mediaList = await request(app).get('/api/posts?type=media');
        assert.equal(mediaList.status, 200);
        assert.ok(Array.isArray(mediaList.body.posts));

        const guestSaved = await request(app).get('/api/posts?feed=saved');
        assert.equal(guestSaved.status, 200);
        assert.equal(guestSaved.body.posts.length, 0);

        const saveRes = await request(app)
            .post(`/api/posts/${linkPost.body.id}/save`)
            .set('Authorization', `Bearer ${userB.token}`);
        assert.equal(saveRes.status, 200);

        const userSaved = await request(app)
            .get('/api/posts?feed=saved')
            .set('Authorization', `Bearer ${userB.token}`);
        assert.equal(userSaved.status, 200);
        assert.ok(userSaved.body.posts.some((p) => p.id === linkPost.body.id));
        assert.ok(!userSaved.body.posts.some((p) => p.id === textPost.body.id));

        const discRes = await request(app).get('/api/posts/discussions?limit=4');
        assert.equal(discRes.status, 200);
        assert.ok(Array.isArray(discRes.body));
        assert.ok(discRes.body.length > 0);
        assert.equal(discRes.body[0].id, textPost.body.id);
        assert.equal(discRes.body[0].comment_count, 2);
    });

    it('returns profile milestones, centralized mod queue, and global/community RSS + canonical SEO links', async () => {
        const profileRes = await request(app).get('/api/users/profile/qol_user_a');
        assert.equal(profileRes.status, 200);
        assert.ok(Array.isArray(profileRes.body.milestones));
        const firstPostMilestone = profileRes.body.milestones.find((m) => m.key === 'first_post');
        assert.ok(firstPostMilestone);
        assert.equal(firstPostMilestone.unlocked, true);

        const unauthQueue = await request(app).get('/api/communities/mod/queue');
        assert.equal(unauthQueue.status, 401);

        const commPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userB.token}`)
            .send({
                title: 'Kuyruk testi gönderisi',
                content: 'Şikayet edilecek içerik',
                community_id: (await request(app).get('/api/communities/oyun_dev_tr')).body.id
            });
        assert.equal(commPost.status, 201);

        const repRes = await request(app)
            .post(`/api/posts/${commPost.body.id}/report`)
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ reason: 'Kuyruk test şikayeti sebebi' });
        assert.equal(repRes.status, 201);

        const modQueue = await request(app)
            .get('/api/communities/mod/queue?status=open')
            .set('Authorization', `Bearer ${userA.token}`);
        assert.equal(modQueue.status, 200);
        assert.ok(modQueue.body.managedCount >= 1);
        assert.ok(modQueue.body.openCount >= 1);
        assert.ok(modQueue.body.reports.some((r) => Number(r.post_id) === Number(commPost.body.id)));

        const rssRes = await request(app).get('/rss.xml');
        assert.equal(rssRes.status, 200);
        assert.match(String(rssRes.headers['content-type'] || ''), /rss\+xml/i);
        assert.match(rssRes.text, /<rss version="2\.0">/);

        const commRssRes = await request(app).get('/n/oyun_dev_tr/rss');
        assert.equal(commRssRes.status, 200);
        assert.match(commRssRes.text, /<rss version="2\.0">/);

        const homeHtml = await request(app).get('/');
        assert.equal(homeHtml.status, 200);
        assert.match(homeHtml.text, /<link rel="canonical"/);
        assert.match(homeHtml.text, /<link rel="alternate" type="application\/rss\+xml"[^>]+href="\/rss\.xml"/);
    });
});
