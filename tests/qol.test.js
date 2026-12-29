const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: ioClient } = require('socket.io-client');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');
const { pool } = require('../db/database');
const { recordDailyStreak } = require('../utils/retention');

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

    it('returns related discussions prioritizing same community and filtering current, removed, and NSFW posts', async () => {
        const commRes = await request(app).get('/api/communities/oyun_dev_tr');
        assert.equal(commRes.status, 200);
        const commId = commRes.body.id;

        const targetPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ title: 'Ana SFW Oyun Tartışması', content: 'Hedef gönderi', community_id: commId });
        assert.equal(targetPost.status, 201);

        const sameCommPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ title: 'Aynı Topluluk İlgili Tartışma', content: 'İlgili', community_id: commId });
        assert.equal(sameCommPost.status, 201);

        const nsfwSameComm = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ title: 'NSFW Aynı Topluluk', content: 'Gizlenmeli', community_id: commId, is_nsfw: true });
        assert.equal(nsfwSameComm.status, 201);

        const removedSameComm = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ title: 'Kaldırılmış Gönderi', content: 'Görünmemeli', community_id: commId });
        assert.equal(removedSameComm.status, 201);
        await pool.query('UPDATE posts SET is_removed = TRUE WHERE id = $1', [removedSameComm.body.id]);

        const otherCommPost = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userB.token}`)
            .send({ title: 'Genel Alanda Tartışma', content: 'Diğer' });
        assert.equal(otherCommPost.status, 201);

        const missingRes = await request(app).get('/api/posts/999999/related');
        assert.equal(missingRes.status, 404);

        const relRes = await request(app).get(`/api/posts/${targetPost.body.id}/related?limit=6`);
        assert.equal(relRes.status, 200);
        assert.ok(Array.isArray(relRes.body));
        assert.ok(relRes.body.length >= 2);
        assert.ok(!relRes.body.some((p) => p.id === targetPost.body.id));
        assert.ok(!relRes.body.some((p) => p.id === nsfwSameComm.body.id));
        assert.ok(!relRes.body.some((p) => p.id === removedSameComm.body.id));
        assert.equal(relRes.body[0].same_community, true);
        assert.ok(relRes.body.some((p) => p.id === sameCommPost.body.id && p.same_community === true));
        assert.ok(relRes.body.some((p) => p.id === otherCommPost.body.id && p.same_community === false));

        const nsfwRelRes = await request(app).get(`/api/posts/${nsfwSameComm.body.id}/related?limit=6`);
        assert.equal(nsfwRelRes.status, 200);
        assert.ok(!nsfwRelRes.body.some((p) => p.id === nsfwSameComm.body.id));
    });

    it('sends deduplicated upvote milestone notifications for posts and comments reaching score 5', async () => {
        const voters = await Promise.all([
            registerAndLogin('ms_voter_1'),
            registerAndLogin('ms_voter_2'),
            registerAndLogin('ms_voter_3'),
            registerAndLogin('ms_voter_4')
        ]);

        const postRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ title: 'Eşik Bildirimi Test Gönderisi', content: 'Beş oya ulaşmalı.' });
        assert.equal(postRes.status, 201);
        const postId = postRes.body.id;

        for (const v of voters) {
            const vr = await request(app)
                .post(`/api/posts/${postId}/vote`)
                .set('Authorization', `Bearer ${v.token}`)
                .send({ voteType: 1 });
            assert.equal(vr.status, 200);
        }

        // Toggle voter 4 off (score 4) and back on (score 5) -> MUST NOT duplicate milestone notification
        await request(app)
            .post(`/api/posts/${postId}/vote`)
            .set('Authorization', `Bearer ${voters[3].token}`)
            .send({ voteType: 1 });
        await request(app)
            .post(`/api/posts/${postId}/vote`)
            .set('Authorization', `Bearer ${voters[3].token}`)
            .send({ voteType: 1 });

        const postNotifs = await request(app)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${userA.token}`);
        assert.equal(postNotifs.status, 200);
        const postMilestoneNotifs = postNotifs.body.notifications.filter(
            (n) => n.type === 'upvote' && Number(n.post_id) === Number(postId) && !n.comment_id
        );
        assert.equal(postMilestoneNotifs.length, 1);
        assert.match(postMilestoneNotifs[0].message, /5 puana ulaştı/);

        // Comment reaching score 5 also triggers 1 upvote notification
        const commRes = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${userA.token}`)
            .send({ content: 'Eşik testi yorumu' });
        assert.equal(commRes.status, 201);
        const commentId = commRes.body.id;

        for (const v of voters) {
            const cv = await request(app)
                .post(`/api/comments/${commentId}/vote`)
                .set('Authorization', `Bearer ${v.token}`)
                .send({ voteType: 1 });
            assert.equal(cv.status, 200);
        }

        const commNotifs = await request(app)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${userA.token}`);
        const commentMilestoneNotifs = commNotifs.body.notifications.filter(
            (n) => n.type === 'upvote' && Number(n.comment_id) === Number(commentId)
        );
        assert.equal(commentMilestoneNotifs.length, 1);
        assert.match(commentMilestoneNotifs[0].message, /5 puana ulaştı/);
    });

    it('tracks daily streaks, resets after gap while preserving longest, and notifies at 3 days', async () => {
        const streakUser = await registerAndLogin('streak_tester');
        const userId = streakUser.user.id;

        const d1 = new Date('2026-01-10T10:00:00Z');
        const d2 = new Date('2026-01-11T10:00:00Z');
        const d3 = new Date('2026-01-12T10:00:00Z');
        const d6 = new Date('2026-01-15T10:00:00Z');

        const s1 = await recordDailyStreak(pool, userId, { now: d1 });
        assert.equal(s1.current, 1);
        assert.equal(s1.longest, 1);
        assert.equal(s1.updated, true);

        const s1Again = await recordDailyStreak(pool, userId, { now: d1 });
        assert.equal(s1Again.current, 1);
        assert.equal(s1Again.updated, false);

        const s2 = await recordDailyStreak(pool, userId, { now: d2 });
        assert.equal(s2.current, 2);
        assert.equal(s2.longest, 2);
        assert.equal(s2.milestoneHit, null);

        const s3 = await recordDailyStreak(pool, userId, { now: d3 });
        assert.equal(s3.current, 3);
        assert.equal(s3.longest, 3);
        assert.equal(s3.milestoneHit, 3);

        const notifsRes = await request(app)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${streakUser.token}`);
        assert.ok(notifsRes.body.notifications.some((n) => n.type === 'streak' && /3 günlük/.test(n.message)));

        const sGap = await recordDailyStreak(pool, userId, { now: d6 });
        assert.equal(sGap.current, 1);
        assert.equal(sGap.longest, 3);

        // API check-in endpoint + /auth/me + /users/profile/:username
        const checkinRes = await request(app)
            .post('/api/users/me/streak/checkin')
            .set('Authorization', `Bearer ${streakUser.token}`);
        assert.equal(checkinRes.status, 200);
        assert.equal(checkinRes.body.streak.active_today, true);
        assert.ok(checkinRes.body.streak.longest >= 3);

        const meRes = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${streakUser.token}`);
        assert.equal(meRes.status, 200);
        assert.equal(meRes.body.streak_active_today, true);
        assert.ok(meRes.body.streak_longest >= 3);

        const profRes = await request(app).get('/api/users/profile/streak_tester');
        assert.equal(profRes.status, 200);
        assert.ok(profRes.body.streak);
        assert.ok(profRes.body.streak.longest >= 3);
        const streakMilestone = profRes.body.milestones.find((m) => m.key === 'streak_7_days');
        assert.ok(streakMilestone);
        assert.equal(streakMilestone.target, 7);
    });

    it('lets local users join starter communities idempotently via POST /api/auth/starter-communities', async () => {
        const localUser = await registerAndLogin('starter_local');

        const unauth = await request(app)
            .post('/api/auth/starter-communities')
            .send({ communities: ['oyun_dev_tr'] });
        assert.equal(unauth.status, 401);

        const firstJoin = await request(app)
            .post('/api/auth/starter-communities')
            .set('Authorization', `Bearer ${localUser.token}`)
            .send({ communities: ['oyun_dev_tr', 'OYUN_DEV_TR', 'olmayan_topluluk'] });
        assert.equal(firstJoin.status, 200);
        assert.equal(firstJoin.body.joinedCount, 1);

        const secondJoin = await request(app)
            .post('/api/auth/starter-communities')
            .set('Authorization', `Bearer ${localUser.token}`)
            .send({ communities: ['oyun_dev_tr'] });
        assert.equal(secondJoin.status, 200);
        assert.equal(secondJoin.body.joinedCount, 0);

        const commDetail = await request(app)
            .get('/api/communities/oyun_dev_tr')
            .set('Authorization', `Bearer ${localUser.token}`);
        assert.equal(commDetail.status, 200);
        assert.equal(commDetail.body.user_role, 'member');
    });
});
