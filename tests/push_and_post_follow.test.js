const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite, registerAndLogin } = require('./helpers');
const { getTestPushOutbox, clearTestPushOutbox } = require('../utils/webPush');

describe('Web Push Notifications & Post Following Tests', () => {
    let alice;
    let bob;
    let charlie;
    let postId;

    before(async () => {
        await setupSuite();
        clearTestPushOutbox();
        alice = await registerAndLogin('push_alice');
        bob = await registerAndLogin('push_bob');
        charlie = await registerAndLogin('push_charlie');
    });

    after(async () => {
        clearTestPushOutbox();
        await teardownSuite();
    });

    it('serves PWA PNG icons, manifest PNG entries, and push-enabled service worker', async () => {
        const [manifestRes, swRes, icon192, icon512, badge72] = await Promise.all([
            request(app).get('/manifest.json'),
            request(app).get('/sw.js'),
            request(app).get('/icons/icon-192.png'),
            request(app).get('/icons/icon-512.png'),
            request(app).get('/icons/badge-72.png')
        ]);

        assert.equal(manifestRes.status, 200);
        assert.equal(manifestRes.body.theme_color, '#0b0d14');
        assert.ok(manifestRes.body.icons.some((i) => i.src === '/icons/icon-192.png'));
        assert.ok(manifestRes.body.icons.some((i) => i.src === '/icons/icon-512.png'));
        assert.equal(swRes.status, 200);
        assert.match(swRes.text, /addEventListener\('push'/);
        assert.match(swRes.text, /addEventListener\('notificationclick'/);
        assert.equal(icon192.status, 200);
        assert.equal(icon512.status, 200);
        assert.equal(badge72.status, 200);
    });

    it('manages push subscriptions and sends test push notifications', async () => {
        const keyRes = await request(app).get('/api/notifications/push/vapid-key');
        assert.equal(keyRes.status, 200);
        assert.equal(typeof keyRes.body.enabled, 'boolean');

        const subAlice = await request(app)
            .post('/api/notifications/push/subscribe')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({
                endpoint: 'https://push.example.test/sub/alice-desktop',
                keys: { p256dh: 'BOr7fakePublicKeyForAliceDesktop1234567890', auth: 'aliceAuthSecret123' }
            });
        assert.equal(subAlice.status, 201);
        assert.equal(subAlice.body.subscribed, true);

        const subBob = await request(app)
            .post('/api/notifications/push/subscribe')
            .set('Authorization', `Bearer ${bob.token}`)
            .send({
                endpoint: 'https://push.example.test/sub/bob-pwa',
                keys: { p256dh: 'BOr7fakePublicKeyForBobPwa123456789012345', auth: 'bobAuthSecret456' }
            });
        assert.equal(subBob.status, 201);

        const statusRes = await request(app)
            .get('/api/notifications/push/status')
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.body.subscriptionCount, 1);

        clearTestPushOutbox();
        const testRes = await request(app)
            .post('/api/notifications/push/test')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({});
        assert.equal(testRes.status, 200);
        assert.equal(testRes.body.sent, 1);
        assert.equal(getTestPushOutbox().length, 1);
        assert.equal(getTestPushOutbox()[0].payload.type, 'test');
    });

    it('auto-follows own post on creation and does not broadcast push on new post', async () => {
        clearTestPushOutbox();
        const createRes = await request(app)
            .post('/api/posts')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({
                title: 'Takip ve Push Test Gönderisi',
                content: 'Bu gönderiye yorum gelince bildirim gidecek.'
            });
        assert.equal(createRes.status, 201);
        postId = createRes.body.id;

        assert.equal(getTestPushOutbox().length, 0);

        const aliceView = await request(app)
            .get(`/api/posts/${postId}`)
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(aliceView.status, 200);
        assert.equal(aliceView.body.is_following, true);

        const bobView = await request(app)
            .get(`/api/posts/${postId}`)
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(bobView.status, 200);
        assert.equal(bobView.body.is_following, false);
    });

    it('notifies followed post subscribers (including default owner) on new comments and respects unfollow', async () => {
        const followRes = await request(app)
            .post(`/api/posts/${postId}/follow`)
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(followRes.status, 200);
        assert.equal(followRes.body.following, true);
        assert.equal(followRes.body.followerCount, 2);

        clearTestPushOutbox();
        const c1 = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${charlie.token}`)
            .send({ content: 'Harika gönderi, takipçilere bildirim gitmeli!' });
        assert.equal(c1.status, 201);

        const outbox1 = getTestPushOutbox();
        const alicePush = outbox1.find((p) => p.userId === alice.user.id && p.payload.type === 'comment');
        const bobPush = outbox1.find((p) => p.userId === bob.user.id && p.payload.type === 'comment');
        assert.ok(alicePush, 'Alice should receive push for comment on her auto-followed post');
        assert.ok(bobPush, 'Bob should receive push for comment on followed post');
        assert.match(bobPush.payload.body, /takip ettiğin gönderiye yorum yaptı/);
        assert.match(bobPush.payload.url, new RegExp(`/comments/${postId}#comment-${c1.body.id}`));

        const unfollowAlice = await request(app)
            .post(`/api/posts/${postId}/follow`)
            .set('Authorization', `Bearer ${alice.token}`);
        assert.equal(unfollowAlice.status, 200);
        assert.equal(unfollowAlice.body.following, false);

        clearTestPushOutbox();
        const c2 = await request(app)
            .post(`/api/comments/${postId}`)
            .set('Authorization', `Bearer ${charlie.token}`)
            .send({ content: 'İkinci yorum: Alice takipten çıktı.' });
        assert.equal(c2.status, 201);

        const outbox2 = getTestPushOutbox();
        assert.equal(outbox2.some((p) => p.userId === alice.user.id), false);
        assert.equal(outbox2.some((p) => p.userId === bob.user.id && p.payload.type === 'comment'), true);
    });

    it('sends push notification for DM messages and respects dm notification preference and unsubscribe', async () => {
        clearTestPushOutbox();
        const dmRes = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${charlie.token}`)
            .send({
                receiverId: bob.user.id,
                content: 'Selam Bob, bu bir DM push testidir!'
            });
        assert.equal(dmRes.status, 201);

        const dmPush = getTestPushOutbox().find((p) => p.userId === bob.user.id && p.payload.type === 'dm');
        assert.ok(dmPush, 'Bob should receive push notification for DM');
        assert.match(dmPush.payload.title, /push_charlie/);
        assert.match(dmPush.payload.body, /DM push testidir/);
        assert.match(dmPush.payload.url, new RegExp(`dm=${charlie.user.id}`));

        const acceptDm = await request(app)
            .post(`/api/dm/requests/${charlie.user.id}/accept`)
            .set('Authorization', `Bearer ${bob.token}`);
        assert.equal(acceptDm.status, 200);

        const prefRes = await request(app)
            .put('/api/auth/me/notif-prefs')
            .set('Authorization', `Bearer ${bob.token}`)
            .send({ dm: false });
        assert.equal(prefRes.status, 200);
        assert.equal(prefRes.body.dm, false);

        clearTestPushOutbox();
        const dmRes2 = await request(app)
            .post('/api/dm/send')
            .set('Authorization', `Bearer ${charlie.token}`)
            .send({
                receiverId: bob.user.id,
                content: 'Bu mesaj push tetiklememeli.'
            });
        assert.equal(dmRes2.status, 201);
        assert.equal(getTestPushOutbox().length, 0);

        const unsubRes = await request(app)
            .post('/api/notifications/push/unsubscribe')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ endpoint: 'https://push.example.test/sub/alice-desktop' });
        assert.equal(unsubRes.status, 200);
        assert.equal(unsubRes.body.subscribed, false);

        clearTestPushOutbox();
        const testAfterUnsub = await request(app)
            .post('/api/notifications/push/test')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({});
        assert.equal(testAfterUnsub.status, 200);
        assert.equal(testAfterUnsub.body.sent, 0);
        assert.equal(getTestPushOutbox().length, 0);
    });
});
