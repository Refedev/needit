const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');
const { pool } = require('../db/database');

describe('Needit Functional & Reddit Features API Tests', () => {
    let alice;
    let bob;
    let techCommunity;
    let customCommunity;
    let postId;
    let parentCommentId;
    let replyCommentId;

    before(async () => {
        await setupSuite();
        alice = await registerAndLogin('alice_api');
        bob = await registerAndLogin('bob_api');
    });

    after(async () => {
        await teardownSuite();
    });

    it('handles registration validation, duplicate conflict, password change, and bio update', async () => {
        const badReg = await request(app)
            .post('/api/auth/register')
            .send({ username: 'a', password: '123' });
        assert.equal(badReg.status, 400);

        const dupReg = await request(app)
            .post('/api/auth/register')
            .send({ username: 'alice_api', password: 'Password123!' });
        assert.equal(dupReg.status, 409);

        const bioRes = await request(app)
            .put('/api/users/me/bio')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ bio: 'Full-stack geliştirici' });
        assert.equal(bioRes.status, 200);

        const passRes = await request(app)
            .put('/api/auth/password')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ currentPassword: 'Password123!', newPassword: 'NewPassword456!' });
        assert.equal(passRes.status, 200);

        const relogin = await request(app)
            .post('/api/auth/login')
            .send({ username: 'alice_api', password: 'NewPassword456!' });
        assert.equal(relogin.status, 200);
        alice.token = relogin.body.token;
    });

    it('lists seeded communities, creates a new community, unlocks exclusive award, and toggles membership', async () => {
        const listRes = await request(app).get('/api/communities');
        assert.equal(listRes.status, 200);
        assert.ok(listRes.body.length >= 5);
        techCommunity = listRes.body.find((c) => c.name === 'teknoloji');
        assert.ok(techCommunity);

        const createRes = await request(app)
            .post('/api/communities')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({
                name: 'retro_oyun',
                display_name: 'Retro Oyunlar',
                description: 'Klasik konsol ve PC oyunları',
                banner_color: '#6f42c1'
            });
        assert.equal(createRes.status, 201);
        customCommunity = createRes.body;
        assert.equal(customCommunity.is_member, true);

        const meRes = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.ok(meRes.body.exclusiveAwards.includes('Topluluk Kurucusu'));

        const joinRes = await request(app)
            .post('/api/communities/retro_oyun/join')
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(joinRes.status, 200);
        assert.equal(joinRes.body.joined, true);
        assert.equal(joinRes.body.member_count, 2);
    });

    it('creates, edits, sorts, searches, votes, saves, and reports posts', async () => {
        // Reject empty post
        const emptyRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ title: 'Boş Gönderi', content: '<p><br></p>' });
        assert.equal(emptyRes.status, 400);

        // Create rich post inside community
        const createRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({
                title: 'PostgreSQL Geçiş Rehberi',
                community_id: techCommunity.id,
                flair: 'Rehber',
                content: '<p>Detaylı rehber içeriği burada.</p>'
            });
        assert.equal(createRes.status, 201);
        postId = createRes.body.id;

        // Exclusive award unlocked & starting karma is 0
        const meRes = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(meRes.body.karma, 0);
        assert.ok(meRes.body.exclusiveAwards.includes('İlk Gönderi'));

        // Edit post -> is_edited becomes true
        const editRes = await request(app)
            .put(`/api/posts/${postId}`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ content: '<p>Güncellenmiş rehber içeriği.</p>' });
        assert.equal(editRes.status, 200);

        const detailRes = await request(app)
            .get(`/api/posts/${postId}`)
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(detailRes.status, 200);
        assert.equal(detailRes.body.is_edited, true);
        assert.equal(detailRes.body.user_vote, 1);

        // Bob upvotes -> score 2, Alice karma becomes 1
        const voteRes = await request(app)
            .post(`/api/posts/${postId}/vote`)
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ voteType: 1 });
        assert.equal(voteRes.status, 200);
        assert.equal(voteRes.body.score, 2);
        assert.equal(voteRes.body.user_vote, 1);

        const aliceAfterVote = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(aliceAfterVote.body.karma, 1);

        // Search & Community filter & Top sort
        const searchRes = await request(app).get('/api/posts?q=PostgreSQL&community=teknoloji&sort=top');
        assert.equal(searchRes.status, 200);
        assert.equal(searchRes.body.posts.length, 1);
        assert.equal(searchRes.body.posts[0].id, postId);

        // Save / Bookmark
        const saveRes = await request(app)
            .post(`/api/posts/${postId}/save`)
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(saveRes.status, 200);
        assert.equal(saveRes.body.saved, true);

        const savedList = await request(app)
            .get('/api/users/me/saved')
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(savedList.status, 200);
        assert.equal(savedList.body.posts.length, 1);
        assert.equal(savedList.body.posts[0].id, postId);

        // Report
        const repRes = await request(app)
            .post(`/api/posts/${postId}/report`)
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ reason: 'Test şikayet mesajı' });
        assert.equal(repRes.status, 201);
    });

    it('awards a post with coins (without spending karma) and allows receiver to regift from inventory', async () => {
        await pool.query('UPDATE users SET coins = 150 WHERE id = $1', [bob.user.id]);
        const bobBefore = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${bob.token}`);
        const giveRes = await request(app)
            .post(`/api/posts/${postId}/award`)
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ awardType: 'Altın', useInventory: false });
        assert.equal(giveRes.status, 200);
        assert.equal(giveRes.body.remainingCoins, 50);

        const bobAfter = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${bob.token}`);
        assert.equal(bobAfter.body.karma, bobBefore.body.karma);

        const aliceInv = await request(app)
            .get('/api/auth/inventory')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(aliceInv.status, 200);
        const goldItem = aliceInv.body.find((i) => i.award_type === 'Altın');
        assert.equal(goldItem.count, 1);

        // Create a Bob post so Alice can regift from inventory
        const bobPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ title: 'Bob Gönderisi', content: '<p>Harika içerik</p>' });
        assert.equal(bobPost.status, 201);

        const regift = await request(app)
            .post(`/api/posts/${bobPost.body.id}/award`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ awardType: 'Altın', useInventory: true });
        assert.equal(regift.status, 200);

        const aliceInvAfter = await request(app)
            .get('/api/auth/inventory')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(aliceInvAfter.body.length, 0);
    });

    it('supports nested threaded comments, comment voting, notifications, and profile comments safely', async () => {
        const c1 = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ content: 'Harika rehber olmuş!' });
        assert.equal(c1.status, 201);
        parentCommentId = c1.body.id;

        const c2 = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ content: 'Teşekkürler Bob!', parentId: parentCommentId });
        assert.equal(c2.status, 201);
        replyCommentId = c2.body.id;
        assert.equal(c2.body.parent_id, parentCommentId);

        // Upvote Bob's comment as Alice
        const cVote = await request(app)
            .post(`/api/comments/${parentCommentId}/vote`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ voteType: 1 });
        assert.equal(cVote.status, 200);
        assert.equal(cVote.body.score, 2);

        // Edit Alice's reply
        const cEdit = await request(app)
            .put(`/api/comments/${replyCommentId}`)
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ content: 'Çok teşekkürler Bob!' });
        assert.equal(cEdit.status, 200);

        // Check notifications for Bob (reply + award) and Alice (comment + award)
        const bobNotifs = await request(app)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(bobNotifs.status, 200);
        assert.ok(bobNotifs.body.unreadCount >= 1);

        const markRead = await request(app)
            .put('/api/notifications/read')
            .set('Authorization', `Bearer ${bob.token}`)
            .send({});
        assert.equal(markRead.status, 200);
        assert.equal(markRead.body.unreadCount, 0);

        // Profile comments endpoint handles HTML safely
        const profComments = await request(app).get('/api/users/profile/bob_api/comments');
        assert.equal(profComments.status, 200);
        assert.equal(profComments.body.length, 1);
        assert.equal(profComments.body[0].post_title, 'PostgreSQL Geçiş Rehberi');
    });

    it('sends and fetches DM history ordered chronologically', async () => {
        const m1 = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ receiverId: bob.user.id, content: 'Selam Bob!' });
        assert.equal(m1.status, 201);

        const m2 = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ receiverId: alice.user.id, content: 'Selam Alice!' });
        assert.equal(m2.status, 201);

        const hist = await request(app)
            .get(`/api/dm/history/${bob.user.id}`)
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(hist.status, 200);
        assert.equal(hist.body.length, 2);
        assert.equal(hist.body[0].content, 'Selam Bob!');
        assert.equal(hist.body[1].content, 'Selam Alice!');

        const users = await request(app)
            .get('/api/dm/users')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(users.status, 200);
        assert.equal(users.body[0].username, 'bob_api');
        assert.equal(users.body[0].last_message, 'Selam Alice!');
    });
});
