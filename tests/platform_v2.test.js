const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');

describe('Needit Platform v2 Features Tests', () => {
    let adminUser;
    let memberUser;
    let tempUser;
    let commId;
    let post1Id;
    let post2Id;
    let customFeedId;

    before(async () => {
        await setupSuite();
        adminUser = await registerAndLogin('v2_admin');
        memberUser = await registerAndLogin('v2_member');
        tempUser = await registerAndLogin('v2_temp');

        const cRes = await request(app)
            .post('/api/communities')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({
                name: 'v2_tech',
                display_name: 'V2 Teknoloji',
                description: 'V2 topluluk testleri',
                banner_color: '#3b76f6'
            });
        assert.equal(cRes.status, 201);
        commId = cRes.body.id;

        const jRes = await request(app)
            .post('/api/communities/v2_tech/join')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(jRes.status, 200);
    });

    after(async () => {
        await teardownSuite();
    });

    it('supports httpOnly cookie login, refresh token rotation, and logout revocation', async () => {
        const loginRes = await request(app)
            .post('/api/auth/login')
            .send({ username: 'v2_member', password: 'Password123!' });
        assert.equal(loginRes.status, 200);
        const setCookies = loginRes.headers['set-cookie'] || [];
        assert.ok(setCookies.some((c) => c.startsWith('needit_token=') && /HttpOnly/i.test(c)));
        assert.ok(setCookies.some((c) => c.startsWith('needit_refresh=') && /HttpOnly/i.test(c)));

        const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
        const meRes = await request(app)
            .get('/api/auth/me')
            .set('Cookie', cookieHeader);
        assert.equal(meRes.status, 200);
        assert.equal(meRes.body.username, 'v2_member');

        const refreshCookie = setCookies.find((c) => c.startsWith('needit_refresh=')).split(';')[0];
        const refreshRes = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', refreshCookie);
        assert.equal(refreshRes.status, 200);
        assert.ok(refreshRes.body.token);

        // Old rotated refresh token must fail
        const replayRes = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', refreshCookie);
        assert.equal(replayRes.status, 401);

        const newRefreshCookie = (refreshRes.headers['set-cookie'] || [])
            .find((c) => c.startsWith('needit_refresh='))
            .split(';')[0];
        const logoutRes = await request(app)
            .post('/api/auth/logout')
            .set('Cookie', newRefreshCookie);
        assert.equal(logoutRes.status, 200);
        assert.equal(logoutRes.body.loggedOut, true);

        const afterLogoutRefresh = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', newRefreshCookie);
        assert.equal(afterLogoutRefresh.status, 401);
    });

    it('supports community flairs, member user_flair, wiki, and modlog recording', async () => {
        const postFlair = await request(app)
            .post('/api/communities/v2_tech/flairs')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({ label: 'Rehber', bg_color: '#2563eb', text_color: '#ffffff', kind: 'post' });
        assert.equal(postFlair.status, 201);

        const userFlairTpl = await request(app)
            .post('/api/communities/v2_tech/flairs')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({ label: 'Geliştirici', bg_color: '#059669', text_color: '#ffffff', kind: 'user' });
        assert.equal(userFlairTpl.status, 201);

        const setMyFlair = await request(app)
            .put('/api/communities/v2_tech/my-flair')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ user_flair: 'Geliştirici' });
        assert.equal(setMyFlair.status, 200);
        assert.equal(setMyFlair.body.user_flair, 'Geliştirici');

        const wikiRes = await request(app)
            .put('/api/communities/v2_tech')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({ wiki_content: '# Topluluk Rehberi\nKurallara uyalım.' });
        assert.equal(wikiRes.status, 200);
        assert.match(wikiRes.body.wiki_content, /Topluluk Rehberi/);

        const commDetail = await request(app)
            .get('/api/communities/v2_tech')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(commDetail.status, 200);
        assert.equal(commDetail.body.user_flair, 'Geliştirici');
        assert.equal(commDetail.body.flairs.length, 2);
        assert.ok(Number.isInteger(commDetail.body.online_count));

        const modLogs = await request(app)
            .get('/api/communities/v2_tech/modlog')
            .set('Authorization', `Bearer ${adminUser.token}`);
        assert.equal(modLogs.status, 200);
        assert.ok(modLogs.body.some((l) => l.action === 'create_flair'));
        assert.ok(modLogs.body.some((l) => l.action === 'update_wiki'));

        const delFlair = await request(app)
            .delete(`/api/communities/v2_tech/flairs/${userFlairTpl.body.id}`)
            .set('Authorization', `Bearer ${adminUser.token}`);
        assert.equal(delFlair.status, 200);
    });

    it('supports custom feeds, flair/type/FTS filters, and cursor pagination', async () => {
        const p1 = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({
                title: 'PostgreSQL Performans İpuçları',
                community_id: commId,
                flair: 'Rehber',
                content: '<p>İndeksleme ve sorgu optimizasyonu.</p>'
            });
        assert.equal(p1.status, 201);
        post1Id = p1.body.id;

        const p2 = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({
                title: 'Rust vs Go Tartışması',
                community_id: commId,
                content: '<p>Sistem programlama seçimi.</p>',
                poll_options: ['Rust', 'Go'],
                poll_duration_days: 3
            });
        assert.equal(p2.status, 201);
        post2Id = p2.body.id;

        // Custom Feed CRUD
        const cfRes = await request(app)
            .post('/api/feeds')
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({
                name: 'Benim Teknoloji Akışım',
                description: 'Seçilmiş teknoloji toplulukları',
                is_public: true,
                community_ids: [commId]
            });
        assert.equal(cfRes.status, 201);
        customFeedId = cfRes.body.id;

        const feedPosts = await request(app).get(`/api/posts?customFeed=${customFeedId}`);
        assert.equal(feedPosts.status, 200);
        assert.equal(feedPosts.body.posts.length, 2);

        // Flair & Type filters + colored flair metadata
        const flairFilter = await request(app).get('/api/posts?flair=Rehber');
        assert.equal(flairFilter.status, 200);
        assert.equal(flairFilter.body.posts.length, 1);
        assert.equal(flairFilter.body.posts[0].flair_bg_color, '#2563eb');

        const pollFilter = await request(app).get('/api/posts?type=poll');
        assert.equal(pollFilter.status, 200);
        assert.equal(pollFilter.body.posts.length, 1);
        assert.equal(pollFilter.body.posts[0].id, post2Id);

        // FTS search
        const ftsRes = await request(app).get('/api/posts?q=PostgreSQL');
        assert.equal(ftsRes.status, 200);
        assert.ok(ftsRes.body.posts.some((p) => p.id === post1Id));

        // Cursor pagination on sort=new
        const page1 = await request(app).get('/api/posts?sort=new&limit=1');
        assert.equal(page1.status, 200);
        assert.equal(page1.body.posts.length, 1);
        assert.equal(page1.body.pagination.hasMore, true);
        assert.ok(page1.body.pagination.nextCursor);

        const page2 = await request(app).get(`/api/posts?sort=new&limit=1&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`);
        assert.equal(page2.status, 200);
        assert.equal(page2.body.posts.length, 1);
        assert.notEqual(page2.body.posts[0].id, page1.body.posts[0].id);
    });

    it('supports notification preferences filtering, data export, and account deletion', async () => {
        // Turn off comment notifications for adminUser
        const prefRes = await request(app)
            .put('/api/auth/me/notif-prefs')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({ comment: false });
        assert.equal(prefRes.status, 200);
        assert.equal(prefRes.body.comment, false);

        // memberUser comments on adminUser's post; comment notification should be suppressed
        const cRes = await request(app)
            .post(`/api/comments/${post1Id}`)
            .set('Authorization', `Bearer ${memberUser.token}`)
            .send({ content: 'Bildirim testi yorumu' });
        assert.equal(cRes.status, 201);

        const adminNotifs = await request(app)
            .get('/api/notifications')
            .set('Authorization', `Bearer ${adminUser.token}`);
        assert.equal(adminNotifs.status, 200);
        assert.equal(adminNotifs.body.notifications.some((n) => n.type === 'comment' && n.post_id === post1Id), false);

        // Check author_flair is returned on comment list
        const commList = await request(app).get(`/api/comments/${post1Id}`);
        const memberComment = commList.body.find((c) => c.id === cRes.body.id);
        assert.equal(memberComment.author_flair, 'Geliştirici');

        // Data export excludes password hash
        const exportRes = await request(app)
            .get('/api/users/me/export')
            .set('Authorization', `Bearer ${memberUser.token}`);
        assert.equal(exportRes.status, 200);
        assert.equal(exportRes.body.profile.username, 'v2_member');
        assert.equal(exportRes.body.profile.password, undefined);
        assert.ok(Array.isArray(exportRes.body.custom_feeds));

        // Account deletion requires valid password
        const badDel = await request(app)
            .delete('/api/auth/me')
            .set('Authorization', `Bearer ${tempUser.token}`)
            .send({ password: 'WrongPassword!' });
        assert.equal(badDel.status, 403);

        const goodDel = await request(app)
            .delete('/api/auth/me')
            .set('Authorization', `Bearer ${tempUser.token}`)
            .send({ password: 'Password123!' });
        assert.equal(goodDel.status, 200);
        assert.equal(goodDel.body.deleted, true);

        const afterDelLogin = await request(app)
            .post('/api/auth/login')
            .send({ username: 'v2_temp', password: 'Password123!' });
        assert.equal(afterDelLogin.status, 400);
    });

    it('serves SEO endpoints, RSS, PWA assets, JSON-LD, health DB status, and custom HTML 404', async () => {
        const health = await request(app).get('/api/health');
        assert.equal(health.status, 200);
        assert.equal(health.body.db, 'connected');

        const robots = await request(app).get('/robots.txt');
        assert.equal(robots.status, 200);
        assert.match(robots.text, /Sitemap:.*\/sitemap\.xml/i);

        const sitemap = await request(app).get('/sitemap.xml');
        assert.equal(sitemap.status, 200);
        assert.match(sitemap.headers['content-type'], /xml/i);
        assert.match(sitemap.text, /\/n\/v2_tech/);

        const rss = await request(app).get('/n/v2_tech.rss');
        assert.equal(rss.status, 200);
        assert.match(rss.text, /<rss version="2\.0">/);
        assert.match(rss.text, /PostgreSQL Performans İpuçları/);

        const postPretty = await request(app).get(`/n/v2_tech/comments/${post1Id}`);
        assert.equal(postPretty.status, 200);
        assert.match(postPretty.text, /<script type="application\/ld\+json">/);
        assert.match(postPretty.text, /DiscussionForumPosting/);

        const feedPretty = await request(app).get(`/m/${customFeedId}`);
        assert.equal(feedPretty.status, 200);
        assert.match(feedPretty.text, /Benim Teknoloji Akışım/);

        const manifest = await request(app).get('/manifest.json');
        assert.equal(manifest.status, 200);
        assert.equal(manifest.body.short_name, 'Needit');

        const sw = await request(app).get('/sw.js');
        assert.equal(sw.status, 200);

        const notFoundPage = await request(app).get('/bu-sayfa-yok-404');
        assert.equal(notFoundPage.status, 404);
        assert.match(notFoundPage.headers['content-type'], /html/i);
        assert.match(notFoundPage.text, /Aradığın sayfa bulunamadı/i);
    });

    it('stores and returns UTC TIMESTAMPTZ timestamps on new posts without timezone drift', async () => {
        const { pool } = require('../db/database');
        const colRes = await pool.query(`
            SELECT table_name, data_type
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND column_name = 'created_at'
              AND table_name IN ('users', 'posts', 'comments', 'votes', 'messages', 'post_awards', 'user_exclusive_awards')
        `);
        assert.equal(colRes.rows.length, 7);
        for (const row of colRes.rows) {
            assert.equal(row.data_type, 'timestamp with time zone', `${row.table_name}.created_at must be TIMESTAMPTZ`);
        }

        const beforeMs = Date.now();
        const created = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${adminUser.token}`)
            .send({
                title: 'Zaman Dilimi Doğrulama Testi',
                community_id: commId,
                content: '<p>UTC zaman damgası testi</p>'
            });
        assert.equal(created.status, 201);

        const fetched = await request(app).get(`/api/posts/${created.body.id}`);
        assert.equal(fetched.status, 200);
        assert.match(fetched.body.created_at, /Z$/);
        const postMs = new Date(fetched.body.created_at).getTime();
        assert.ok(Math.abs(postMs - beforeMs) < 15000, `Unexpected timestamp drift: ${postMs - beforeMs}ms`);
    });
});
