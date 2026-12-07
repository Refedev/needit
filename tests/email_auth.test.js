const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { request, app, setupSuite, teardownSuite } = require('./helpers');
const { getTestOutbox, clearTestOutbox } = require('../utils/email');

function extractToken(text, pathPrefix) {
    const escaped = pathPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = String(text || '').match(new RegExp(`${escaped}\\?token=([a-f0-9]+)`, 'i'));
    return match ? match[1] : null;
}

describe('Needit Resend Email Verification & Password Reset Tests', () => {
    let userToken;

    before(async () => {
        await setupSuite();
    });

    after(async () => {
        await teardownSuite();
    });

    beforeEach(() => {
        clearTestOutbox();
    });

    it('registers with email, enqueues verification mail, enforces case-insensitive uniqueness, and hides email publicly', async () => {
        const reg = await request(app)
            .post('/api/auth/register')
            .send({
                username: 'email_user1',
                email: 'Elif.Test@Example.com',
                password: 'Password123!'
            });
        assert.equal(reg.status, 201);
        assert.equal(reg.body.email, 'elif.test@example.com');
        assert.equal(reg.body.email_verified, false);
        assert.equal(reg.body.verificationSent, true);

        const outbox = getTestOutbox();
        assert.equal(outbox.length, 1);
        assert.equal(outbox[0].to, 'elif.test@example.com');
        const verifyToken = extractToken(outbox[0].text, '/verify-email');
        assert.ok(verifyToken && verifyToken.length === 64);

        const dupEmail = await request(app)
            .post('/api/auth/register')
            .send({
                username: 'email_user2',
                email: 'ELIF.TEST@example.com',
                password: 'Password123!'
            });
        assert.equal(dupEmail.status, 409);

        // Soft verification: login via email works before verifying
        const loginByEmail = await request(app)
            .post('/api/auth/login')
            .send({ username: 'ELIF.TEST@example.com', password: 'Password123!' });
        assert.equal(loginByEmail.status, 200);
        assert.equal(loginByEmail.body.user.email, 'elif.test@example.com');
        assert.equal(loginByEmail.body.user.email_verified, false);
        userToken = loginByEmail.body.token;

        const pubProfile = await request(app).get('/api/users/profile/email_user1');
        assert.equal(pubProfile.status, 200);
        assert.equal(pubProfile.body.email, undefined);

        // Cooldown guard on resend-verification (just sent at registration)
        const cooldownRes = await request(app)
            .post('/api/auth/resend-verification')
            .set('Authorization', `Bearer ${userToken}`);
        assert.equal(cooldownRes.status, 429);

        // Verify email token succeeds once and blocks replay
        const verifyOk = await request(app)
            .post('/api/auth/verify-email')
            .send({ token: verifyToken });
        assert.equal(verifyOk.status, 200);
        assert.equal(verifyOk.body.verified, true);

        const verifyReplay = await request(app)
            .post('/api/auth/verify-email')
            .send({ token: verifyToken });
        assert.equal(verifyReplay.status, 400);

        const meRes = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${userToken}`);
        assert.equal(meRes.status, 200);
        assert.equal(meRes.body.email, 'elif.test@example.com');
        assert.equal(meRes.body.email_verified, true);
    });

    it('allows changing email with password confirmation and resets verification state', async () => {
        const badPass = await request(app)
            .put('/api/auth/me/email')
            .set('Authorization', `Bearer ${userToken}`)
            .send({ email: 'newmail@example.com', password: 'WrongPassword!' });
        assert.equal(badPass.status, 403);

        const okUpdate = await request(app)
            .put('/api/auth/me/email')
            .set('Authorization', `Bearer ${userToken}`)
            .send({ email: 'NewMail@Example.com', password: 'Password123!' });
        assert.equal(okUpdate.status, 200);
        assert.equal(okUpdate.body.email, 'newmail@example.com');
        assert.equal(okUpdate.body.email_verified, false);
        assert.equal(okUpdate.body.verificationSent, true);

        const outbox = getTestOutbox();
        assert.equal(outbox.length, 1);
        assert.equal(outbox[0].to, 'newmail@example.com');
        const newVerifyToken = extractToken(outbox[0].text, '/verify-email');
        assert.ok(newVerifyToken);

        const verifyNew = await request(app)
            .post('/api/auth/verify-email')
            .send({ token: newVerifyToken });
        assert.equal(verifyNew.status, 200);
        assert.equal(verifyNew.body.verified, true);
    });

    it('supports forgot-password and reset-password with anti-enumeration and refresh revocation', async () => {
        const unknownRes = await request(app)
            .post('/api/auth/forgot-password')
            .send({ email: 'nonexistent@example.com' });
        assert.equal(unknownRes.status, 200);
        assert.equal(getTestOutbox().length, 0);

        // Grab a refresh cookie before password reset
        const preLogin = await request(app)
            .post('/api/auth/login')
            .send({ username: 'email_user1', password: 'Password123!' });
        assert.equal(preLogin.status, 200);
        const oldRefreshCookie = (preLogin.headers['set-cookie'] || [])
            .find((c) => c.startsWith('needit_refresh='))
            .split(';')[0];

        const forgotOk = await request(app)
            .post('/api/auth/forgot-password')
            .send({ email: 'newmail@example.com' });
        assert.equal(forgotOk.status, 200);
        assert.equal(forgotOk.body.message, unknownRes.body.message);

        const outbox = getTestOutbox();
        assert.equal(outbox.length, 1);
        const resetToken = extractToken(outbox[0].text, '/reset-password');
        assert.ok(resetToken && resetToken.length === 64);

        const resetRes = await request(app)
            .post('/api/auth/reset-password')
            .send({ token: resetToken, newPassword: 'BrandNewPassword99!' });
        assert.equal(resetRes.status, 200);
        assert.equal(resetRes.body.reset, true);

        // Replay must fail
        const resetReplay = await request(app)
            .post('/api/auth/reset-password')
            .send({ token: resetToken, newPassword: 'AnotherPassword11!' });
        assert.equal(resetReplay.status, 400);

        // Old refresh token must be revoked
        const oldRefreshTry = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', oldRefreshCookie);
        assert.equal(oldRefreshTry.status, 401);

        // Old password fails, new password succeeds
        const oldPassLogin = await request(app)
            .post('/api/auth/login')
            .send({ username: 'email_user1', password: 'Password123!' });
        assert.equal(oldPassLogin.status, 400);

        const newPassLogin = await request(app)
            .post('/api/auth/login')
            .send({ username: 'email_user1', password: 'BrandNewPassword99!' });
        assert.equal(newPassLogin.status, 200);
    });

    it('serves /verify-email and /reset-password pretty HTML routes and rejects invalid tokens cleanly', async () => {
        const verifyPage = await request(app).get('/verify-email?token=abc');
        assert.equal(verifyPage.status, 200);
        assert.match(verifyPage.text, /E-posta Doğrulama/);

        const resetPage = await request(app).get('/reset-password?token=abc');
        assert.equal(resetPage.status, 200);
        assert.match(resetPage.text, /Şifre Sıfırlama/);

        const badVerify = await request(app)
            .post('/api/auth/verify-email')
            .send({ token: '0'.repeat(64) });
        assert.equal(badVerify.status, 400);
    });
});
