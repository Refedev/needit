const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');

describe('Needit Full Reddit Parity Features', () => {
    let modUser;
    let memberUser;
    let otherUser;
    let commName = 'mod_test_sub';
    let commId;
    let postId;
    let pollPostId;

    before(async () => {
        await setupSuite();
        modUser = await registerAndLogin('mod_user');
        memberUser = await registerAndLogin('member_user');
        otherUser = await registerAndLogin('other_user');

        const commRes = await request(app)
            .post('/api/communities')
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({
                name: commName,
                display_name: 'Mod Test Topluluğu',
                description: 'Açıklama metni',
                banner_color: '#3b76f6'
            });
        assert.equal(commRes.status, 201);
        commId = commRes.body.id;

        const joinRes = await request(app)
            .post(`/api/communities/${commName}/join`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(joinRes.status, 200);
    });

    after(async () => {
        await teardownSuite();
    });

    it('separates post_karma, comment_karma, and coin rewards cleanly without coin farming', async () => {
        // modUser earned +50 coins from Topluluk Kurucusu
        const me1 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${modUser.token}`);
        assert.equal(me1.body.coins, 50);

        const pRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({
                title: 'Karma & Coin Ayrımı Testi <XSS>',
                community_id: commId,
                content: '<p>Merhaba u/member_user</p>',
                is_nsfw: true,
                is_spoiler: true,
                is_oc: true
            });
        assert.equal(pRes.status, 201);
        postId = pRes.body.id;

        // First post badge grants +25 coins => 75 coins
        const me2 = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${modUser.token}`);
        assert.equal(me2.body.coins, 75);

        // Mention notification created for memberUser
        const notifs = await request(app).get('/api/notifications').set('Authorization', `Bearer ${memberUser.token}`);
        assert.ok(notifs.body.notifications.some((n) => n.type === 'mention'));

        // memberUser upvotes modUser's post -> modUser post_karma = 1, comment_karma = 0, coins unchanged (75)
        await request(app)
            .post(`/api/posts/${postId}/vote`)
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ voteType: 1 });

        const modProfile = await request(app).get('/api/users/profile/mod_user');
        assert.equal(modProfile.body.post_karma, 1);
        assert.equal(modProfile.body.comment_karma, 0);
        assert.equal(modProfile.body.karma, 1);
        assert.equal(modProfile.body.coins, undefined); // hidden from other users

        // Verify pretty post URL renders dynamic OG tags safely escaped
        const ogRes = await request(app).get(`/n/${commName}/comments/${postId}/karma-coin-ayrimi`);
        assert.equal(ogRes.status, 200);
        assert.match(ogRes.text, /<meta property="og:title" content="Karma &amp; Coin Ayrımı Testi &lt;XSS&gt; : n\/mod_test_sub"/);
    });

    it('soft-deletes comments while preserving nested child replies', async () => {
        const parentRes = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ content: 'Üst yorum içeriği' });
        assert.equal(parentRes.status, 201);
        const parentId = parentRes.body.id;

        const childRes = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${otherUser.token}`)
            .send({ content: 'Alt yanıt korunmalı!', parentId });
        assert.equal(childRes.status, 201);

        // Soft delete parent comment
        const delRes = await request(app)
            .delete(`/api/comments/${parentId}`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(delRes.status, 200);
        assert.equal(delRes.body.softDeleted, true);

        const listRes = await request(app).get(`/api/comments/${postId}`);
        assert.equal(listRes.status, 200);
        const deletedParent = listRes.body.find((c) => c.id === parentId);
        const keptChild = listRes.body.find((c) => c.id === childRes.body.id);

        assert.ok(deletedParent);
        assert.equal(deletedParent.is_deleted, true);
        assert.equal(deletedParent.username, '[silindi]');
        assert.equal(deletedParent.content, '');
        assert.ok(keptChild);
        assert.equal(keptChild.content, 'Alt yanıt korunmalı!');
    });

    it('supports polls, crossposts, and all Reddit feed sorts (hot, rising, controversial, popular, subscribed)', async () => {
        const pollRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({
                title: 'Favori Diliniz?',
                community_id: commId,
                poll_options: ['JavaScript', 'Python', 'Rust'],
                poll_duration_days: 3
            });
        assert.equal(pollRes.status, 201);
        pollPostId = pollRes.body.id;

        const detail = await request(app).get(`/api/posts/${pollPostId}`);
        assert.equal(detail.body.type, 'poll');
        assert.equal(detail.body.poll.options.length, 3);

        const optId = detail.body.poll.options[0].id;
        const votePoll = await request(app)
            .post(`/api/posts/${pollPostId}/poll/vote`)
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ optionId: optId });
        assert.equal(votePoll.status, 200);
        assert.equal(votePoll.body.poll.total_votes, 1);
        assert.equal(votePoll.body.poll.options[0].percentage, 100);

        // Duplicate poll vote blocked
        const dupPoll = await request(app)
            .post(`/api/posts/${pollPostId}/poll/vote`)
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ optionId: optId });
        assert.equal(dupPoll.status, 409);

        // Crosspost
        const cpRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${otherUser.token}`)
            .send({
                title: 'Harika anket burada',
                crosspost_of: pollPostId
            });
        assert.equal(cpRes.status, 201);
        const cpDetail = await request(app).get(`/api/posts/${cpRes.body.id}`);
        assert.equal(cpDetail.body.type, 'crosspost');
        assert.equal(cpDetail.body.crosspost.id, pollPostId);

        // Sorts & Feeds
        for (const sort of ['hot', 'new', 'top', 'rising', 'controversial']) {
            const sRes = await request(app).get(`/api/posts?sort=${sort}`);
            assert.equal(sRes.status, 200, `sort=${sort} failed`);
        }

        const popRes = await request(app).get('/api/posts?feed=popular');
        assert.equal(popRes.status, 200);
        assert.equal(popRes.body.posts.some((p) => p.is_nsfw), false);

        const subRes = await request(app)
            .get('/api/posts?feed=subscribed')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(subRes.status, 200);
        assert.ok(subRes.body.posts.some((p) => p.id === pollPostId));
    });

    it('supports moderation tools: rules, pin, lock, ban, and report resolution queue', async () => {
        // Update community rules
        const rulesRes = await request(app)
            .put(`/api/communities/${commName}`)
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({
                rules: [{ title: 'Saygılı Ol', description: 'Hakaret yasak' }]
            });
        assert.equal(rulesRes.status, 200);
        assert.equal(rulesRes.body.rules.length, 1);

        // Pin post
        const pinRes = await request(app)
            .post(`/api/posts/${postId}/pin`)
            .set('Authorization', `Bearer ${modUser.token}`);
        assert.equal(pinRes.status, 200);
        assert.equal(pinRes.body.is_pinned, true);

        const commPosts = await request(app).get(`/api/posts?community=${commName}&sort=new`);
        assert.equal(commPosts.body.posts[0].id, postId);

        // Lock post -> new comments rejected 403
        const lockRes = await request(app)
            .post(`/api/posts/${postId}/lock`)
            .set('Authorization', `Bearer ${modUser.token}`);
        assert.equal(lockRes.status, 200);
        assert.equal(lockRes.body.is_locked, true);

        const lockedComment = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ content: 'Kilitli posta yorum' });
        assert.equal(lockedComment.status, 403);

        // Report pollPostId -> mod resolves with action:'remove'
        await request(app)
            .post(`/api/posts/${pollPostId}/report`)
            .set('Authorization', `Bearer ${otherUser.token}`)
            .send({ reason: 'Kural ihlali testi' });

        const queue = await request(app)
            .get(`/api/communities/${commName}/reports`)
            .set('Authorization', `Bearer ${modUser.token}`);
        assert.equal(queue.status, 200);
        const rep = queue.body.find((r) => r.post_id === pollPostId);
        assert.ok(rep);

        const resolveRes = await request(app)
            .put(`/api/communities/${commName}/reports/${rep.id}`)
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ status: 'resolved', action: 'remove' });
        assert.equal(resolveRes.status, 200);

        // Removed post excluded from feed
        const feedAfter = await request(app).get(`/api/posts?community=${commName}`);
        assert.equal(feedAfter.body.posts.some((p) => p.id === pollPostId), false);

        // Ban otherUser -> cannot post in community
        const banRes = await request(app)
            .post(`/api/communities/${commName}/bans`)
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ username: 'other_user', reason: 'Spam' });
        assert.equal(banRes.status, 201);

        const bannedPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${otherUser.token}`)
            .send({ title: 'Yasaklı gönderi', community_id: commId, content: 'Deneme' });
        assert.equal(bannedPost.status, 403);
    });

    it('supports follow, block (DM + feed), hide post, mute community, profile collections, and user search', async () => {
        // Hide postId for memberUser
        const hideRes = await request(app)
            .post(`/api/posts/${postId}/hide`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(hideRes.status, 200);
        assert.equal(hideRes.body.hidden, true);

        const hiddenList = await request(app)
            .get('/api/users/me/hidden')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.ok(hiddenList.body.posts.some((p) => p.id === postId));

        // Upvoted list for memberUser
        const upList = await request(app)
            .get('/api/users/me/upvoted')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.ok(upList.body.posts.some((p) => p.id === postId));

        // Mute community
        const muteRes = await request(app)
            .post(`/api/communities/${commName}/mute`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(muteRes.status, 200);
        assert.equal(muteRes.body.muted, true);

        // Follow & Block
        const followRes = await request(app)
            .post('/api/users/profile/mod_user/follow')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(followRes.status, 200);
        assert.equal(followRes.body.following, true);

        const blockRes = await request(app)
            .post('/api/users/profile/other_user/block')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(blockRes.status, 200);
        assert.equal(blockRes.body.blocked, true);

        // Blocked user cannot send DM
        const blockedDm = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${otherUser.token}`)
            .send({ receiverId: memberUser.user.id, content: 'Engelli mesaj' });
        assert.equal(blockedDm.status, 403);

        // Profile overview & User search
        const ovRes = await request(app).get('/api/users/profile/mod_user/overview');
        assert.equal(ovRes.status, 200);
        assert.ok(ovRes.body.some((it) => it.item_type === 'post'));

        const searchUsers = await request(app).get('/api/users/search?q=mod_user');
        assert.equal(searchUsers.status, 200);
        assert.equal(searchUsers.body[0].username, 'mod_user');
    });
});
