const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');

describe('Needit UX Features API Tests', () => {
    let modUser;
    let memberUser;
    let postId;
    let commId;

    before(async () => {
        await setupSuite();
        modUser = await registerAndLogin('ux_mod');
        memberUser = await registerAndLogin('ux_member');

        const commRes = await request(app)
            .post('/api/communities')
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({
                name: 'ux_comm',
                display_name: 'UX Test Topluluğu',
                description: 'UX testleri',
                banner_color: '#3b76f6'
            });
        assert.equal(commRes.status, 201);
        commId = commRes.body.id;

        const joinRes = await request(app)
            .post('/api/communities/ux_comm/join')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(joinRes.status, 200);

        const postRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({
                title: 'UX Test Gönderisi',
                community_id: commId,
                content: '<p>İçerik</p>'
            });
        assert.equal(postRes.status, 201);
        postId = postRes.body.id;
    });

    after(async () => {
        await teardownSuite();
    });

    it('returns is_op and author_role badges on comments and strips identity on deleted comments', async () => {
        const cOp = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ content: 'OP yorumu' });
        assert.equal(cOp.status, 201);

        const cMod = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ content: 'Mod yorumu' });
        assert.equal(cMod.status, 201);

        const cDeleted = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ content: 'Silinecek yorum' });
        assert.equal(cDeleted.status, 201);

        const delRes = await request(app)
            .delete(`/api/comments/${cDeleted.body.id}`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(delRes.status, 200);

        const listRes = await request(app).get(`/api/comments/${postId}?sort=old`);
        assert.equal(listRes.status, 200);
        assert.equal(listRes.body.length, 3);

        const opRow = listRes.body.find((c) => c.id === cOp.body.id);
        assert.equal(opRow.is_op, true);
        assert.equal(opRow.author_role, null);

        const modRow = listRes.body.find((c) => c.id === cMod.body.id);
        assert.equal(modRow.is_op, false);
        assert.equal(modRow.author_role, 'admin');

        const deletedRow = listRes.body.find((c) => c.id === cDeleted.body.id);
        assert.equal(deletedRow.is_deleted, true);
        assert.equal(deletedRow.is_op, false);
        assert.equal(deletedRow.author_role, null);
    });

    it('validates auth and URL schemes on POST /api/posts/link-preview', async () => {
        const unauth = await request(app)
            .post('/api/posts/link-preview')
            .send({ url: 'https://example.com' });
        assert.equal(unauth.status, 401);

        const badScheme = await request(app)
            .post('/api/posts/link-preview')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ url: 'javascript:alert(1)' });
        assert.equal(badScheme.status, 400);

        const valid = await request(app)
            .post('/api/posts/link-preview')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ url: 'https://example.com/article' });
        assert.equal(valid.status, 200);
        assert.deepEqual(valid.body, { preview: null });
    });

    it('tracks DM unread counts across send, history read, and explicit PUT /read', async () => {
        const send1 = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ receiverId: memberUser.user.id, content: 'Selam!' });
        assert.equal(send1.status, 201);

        const send2 = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ receiverId: memberUser.user.id, content: 'Nasılsın?' });
        assert.equal(send2.status, 201);

        const unread1 = await request(app)
            .get('/api/dm/unread-count')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(unread1.status, 200);
        assert.equal(unread1.body.unreadCount, 2);

        const usersList = await request(app)
            .get('/api/dm/users')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(usersList.status, 200);
        const modEntry = usersList.body.find((u) => u.id === modUser.user.id);
        assert.equal(modEntry.unread_count, 2);

        const hist = await request(app)
            .get(`/api/dm/history/${modUser.user.id}`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(hist.status, 200);
        assert.equal(hist.body.length, 2);

        const unreadAfterHist = await request(app)
            .get('/api/dm/unread-count')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(unreadAfterHist.body.unreadCount, 0);

        const send3 = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${modUser.token}`)
            .send({ receiverId: memberUser.user.id, content: 'Bir mesaj daha' });
        assert.equal(send3.status, 201);

        const readRes = await request(app)
            .put(`/api/dm/read/${modUser.user.id}`)
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(readRes.status, 200);
        assert.equal(readRes.body.markedRead, true);

        const unreadFinal = await request(app)
            .get('/api/dm/unread-count')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(unreadFinal.body.unreadCount, 0);
    });
});
