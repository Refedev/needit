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
        const f1 = await request(app)
            .post('/api/users/profile/ux_member/follow')
            .set('Authorization', `Bearer ${modUser.token}`);
        assert.equal(f1.status, 200);
        const f2 = await request(app)
            .post('/api/users/profile/ux_mod/follow')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(f2.status, 200);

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
        assert.equal(modEntry.dm_status, 'connected');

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

    it('enforces 1-message request limit for non-contacts with accept and reject flows', async () => {
        const strangerA = await registerAndLogin('dm_stranger_a');
        const strangerC = await registerAndLogin('dm_stranger_c');
        const receiverB = await registerAndLogin('dm_receiver_b');

        // 1. Stranger A sends 1 intro message -> succeeds as pending request
        const firstMsg = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${strangerA.token}`)
            .send({ receiverId: receiverB.user.id, content: 'Merhaba, tanışabilir miyiz?' });
        assert.equal(firstMsg.status, 201);
        assert.equal(firstMsg.body.is_request, true);
        assert.equal(firstMsg.body.dm_status, 'outgoing_request');

        // 2. Second message from A before acceptance -> blocked (403)
        const secondBlocked = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${strangerA.token}`)
            .send({ receiverId: receiverB.user.id, content: 'İkinci mesaj gitmemeli' });
        assert.equal(secondBlocked.status, 403);

        // 3. Receiver B sees incoming_request in status and inbox
        const statusB = await request(app)
            .get(`/api/dm/status/${strangerA.user.id}`)
            .set('Authorization', `Bearer ${receiverB.token}`);
        assert.equal(statusB.status, 200);
        assert.equal(statusB.body.dm_status, 'incoming_request');

        const inboxB = await request(app)
            .get('/api/dm/users')
            .set('Authorization', `Bearer ${receiverB.token}`);
        assert.equal(inboxB.status, 200);
        assert.ok(inboxB.body.some((u) => u.id === strangerA.user.id && u.dm_status === 'incoming_request'));

        // 4. Receiver B accepts A's request -> A can now send unlimited messages
        const acceptRes = await request(app)
            .post(`/api/dm/requests/${strangerA.user.id}/accept`)
            .set('Authorization', `Bearer ${receiverB.token}`);
        assert.equal(acceptRes.status, 200);
        assert.equal(acceptRes.body.accepted, true);

        const afterAcceptMsg = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${strangerA.token}`)
            .send({ receiverId: receiverB.user.id, content: 'Teşekkürler, kabul ettiğin için!' });
        assert.equal(afterAcceptMsg.status, 201);
        assert.equal(afterAcceptMsg.body.dm_status, 'connected');

        // 5. Stranger C sends 1 intro message -> B rejects -> unread cleared, hidden from inbox, C blocked from sending again
        const cFirst = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${strangerC.token}`)
            .send({ receiverId: receiverB.user.id, content: 'Spam denemesi' });
        assert.equal(cFirst.status, 201);
        assert.equal(cFirst.body.is_request, true);

        const rejectRes = await request(app)
            .post(`/api/dm/requests/${strangerC.user.id}/reject`)
            .set('Authorization', `Bearer ${receiverB.token}`);
        assert.equal(rejectRes.status, 200);
        assert.equal(rejectRes.body.rejected, true);

        const inboxAfterReject = await request(app)
            .get('/api/dm/users')
            .set('Authorization', `Bearer ${receiverB.token}`);
        assert.equal(inboxAfterReject.body.some((u) => u.id === strangerC.user.id), false);

        const cSecond = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${strangerC.token}`)
            .send({ receiverId: receiverB.user.id, content: 'Tekrar yazıyorum' });
        assert.equal(cSecond.status, 403);
    });
});
