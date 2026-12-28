const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');

describe('Needit Settings & Open Beta Feedback Tests', () => {
    let userA;
    let userB;
    let guestFeedbackId;
    let userAFeedbackId;

    before(async () => {
        await setupSuite();
        userA = await registerAndLogin('fb_user_a');
        userB = await registerAndLogin('fb_user_b');
    });

    after(async () => {
        await teardownSuite();
    });

    it('serves /settings HTML and redirects /feedback to /settings?tab=feedback', async () => {
        const settingsRes = await request(app).get('/settings');
        assert.equal(settingsRes.status, 200);
        assert.match(settingsRes.text, /<meta property="og:title" content="Needit/i);
        assert.match(settingsRes.text, /src="\/js\/pages\/settings\.js\?v=[^"]+"/);

        const fbRedirect = await request(app).get('/feedback');
        assert.equal(fbRedirect.status, 302);
        assert.equal(fbRedirect.headers.location, '/settings?tab=feedback');
    });

    it('allows guest feedback submission with HTML stripping and blocks unsafe page_url', async () => {
        const badUrl = await request(app)
            .post('/api/feedback')
            .send({
                category: 'bug',
                title: 'Kötü link denemesi',
                message: 'Geçersiz protokol test ediliyor.',
                page_url: 'javascript:alert(1)'
            });
        assert.equal(badUrl.status, 400);

        const shortBody = await request(app)
            .post('/api/feedback')
            .send({
                category: 'bug',
                title: 'ab',
                message: 'kısa'
            });
        assert.equal(shortBody.status, 400);

        const okGuest = await request(app)
            .post('/api/feedback')
            .send({
                category: 'ux',
                author_name: 'Deneme <script>alert(1)</script> Misafiri',
                title: 'Mobilde <b>buton</b> taşması',
                message: 'Küçük ekranda <script>evil()</script> üst bar biraz sıkışıyor.',
                page_url: '/login?tab=register',
                rating: 4
            });
        assert.equal(okGuest.status, 201);
        assert.equal(okGuest.body.is_guest, true);
        assert.equal(okGuest.body.author_username, 'Deneme Misafiri');
        assert.equal(okGuest.body.title, 'Mobilde buton taşması');
        assert.equal(okGuest.body.message, 'Küçük ekranda üst bar biraz sıkışıyor.');
        assert.equal(okGuest.body.page_url, '/login?tab=register');
        assert.equal(okGuest.body.rating, 4);
        guestFeedbackId = okGuest.body.id;
    });

    it('supports authenticated feedback creation, category filtering, voting toggle, and owner-only deletion', async () => {
        const okAuth = await request(app)
            .post('/api/feedback')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({
                category: 'feature',
                title: 'Klavye kısayolu özelleştirme',
                message: 'Ayarlar içinden J/K kısayolları da değiştirilebilirse harika olur.',
                rating: 5
            });
        assert.equal(okAuth.status, 201);
        assert.equal(okAuth.body.is_guest, false);
        assert.equal(okAuth.body.author_username, 'fb_user_a');
        assert.equal(okAuth.body.can_delete, true);
        userAFeedbackId = okAuth.body.id;

        // Public list + stats
        const listAll = await request(app).get('/api/feedback');
        assert.equal(listAll.status, 200);
        assert.equal(listAll.body.stats.total, 2);
        assert.equal(listAll.body.stats.ux, 1);
        assert.equal(listAll.body.stats.feature, 1);

        const listFeature = await request(app).get('/api/feedback?category=feature');
        assert.equal(listFeature.status, 200);
        assert.equal(listFeature.body.items.length, 1);
        assert.equal(listFeature.body.items[0].id, userAFeedbackId);

        // Voting requires auth
        const guestVote = await request(app).post(`/api/feedback/${guestFeedbackId}/vote`);
        assert.equal(guestVote.status, 401);

        // Vote on guest feedback from userA & userB, then check sort=top puts it first
        const v1 = await request(app)
            .post(`/api/feedback/${guestFeedbackId}/vote`)
            .set('Authorization', `Bearer ${userA.token}`);
        assert.equal(v1.status, 200);
        assert.equal(v1.body.voted, true);
        assert.equal(v1.body.vote_count, 1);

        const v2 = await request(app)
            .post(`/api/feedback/${guestFeedbackId}/vote`)
            .set('Authorization', `Bearer ${userB.token}`);
        assert.equal(v2.status, 200);
        assert.equal(v2.body.voted, true);
        assert.equal(v2.body.vote_count, 2);

        const topList = await request(app).get('/api/feedback?sort=top');
        assert.equal(topList.status, 200);
        assert.equal(topList.body.items[0].id, guestFeedbackId);
        assert.equal(topList.body.items[0].vote_count, 2);

        // Toggle off vote
        const vToggleOff = await request(app)
            .post(`/api/feedback/${guestFeedbackId}/vote`)
            .set('Authorization', `Bearer ${userA.token}`);
        assert.equal(vToggleOff.status, 200);
        assert.equal(vToggleOff.body.voted, false);
        assert.equal(vToggleOff.body.vote_count, 1);

        // Ownership guard on delete
        const forbiddenDel = await request(app)
            .delete(`/api/feedback/${userAFeedbackId}`)
            .set('Authorization', `Bearer ${userB.token}`);
        assert.equal(forbiddenDel.status, 403);

        const guestDel = await request(app)
            .delete(`/api/feedback/${guestFeedbackId}`)
            .set('Authorization', `Bearer ${userA.token}`);
        assert.equal(guestDel.status, 403);

        const ownerDel = await request(app)
            .delete(`/api/feedback/${userAFeedbackId}`)
            .set('Authorization', `Bearer ${userA.token}`);
        assert.equal(ownerDel.status, 200);
        assert.equal(ownerDel.body.deleted, true);
    });

    it('supports roadmap status updates and filtering via PATCH /api/feedback/:id/status', async () => {
        const fbRes = await request(app)
            .post('/api/feedback')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({
                category: 'feature',
                title: 'Yol haritası durum testi',
                message: 'Durum rozetleri açık, planlandı ve tamamlandı olarak güncellenebilmeli.'
            });
        assert.equal(fbRes.status, 201);
        const fbId = fbRes.body.id;
        assert.equal(fbRes.body.status, 'open');

        // Non-owner non-mod user cannot update status
        const forbiddenPatch = await request(app)
            .patch(`/api/feedback/${fbId}/status`)
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ status: 'planned' });
        assert.equal(forbiddenPatch.status, 403);

        // Owner updates status to planned
        const okPatch = await request(app)
            .patch(`/api/feedback/${fbId}/status`)
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ status: 'planned' });
        assert.equal(okPatch.status, 200);
        assert.equal(okPatch.body.status, 'planned');

        const plannedList = await request(app).get('/api/feedback?status=planned');
        assert.equal(plannedList.status, 200);
        assert.ok(plannedList.body.items.some((i) => i.id === fbId && i.status === 'planned'));
        assert.ok(plannedList.body.statusStats.planned >= 1);
    });
});
