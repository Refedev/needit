const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { request, app, setupSuite, teardownSuite } = require('./helpers');
const { setGoogleExchangeMock } = require('../utils/googleOAuth');
const { getTestOutbox, clearTestOutbox } = require('../utils/email');

function toCookieHeader(setCookieHeader) {
    const arr = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    return arr
        .filter(Boolean)
        .map((c) => String(c).split(';')[0].trim())
        .join('; ');
}

function extractVerifyToken(text) {
    const match = String(text || '').match(/\/verify-email\?token=([a-f0-9]+)/i);
    return match ? match[1] : null;
}

describe('Needit Google OAuth 2.0 (PKCE) Tests', () => {
    let origClientId;
    let origClientSecret;
    let origCallbackUrl;

    before(async () => {
        origClientId = process.env.GOOGLE_CLIENT_ID;
        origClientSecret = process.env.GOOGLE_CLIENT_SECRET;
        origCallbackUrl = process.env.GOOGLE_CALLBACK_URL;
        await setupSuite();
    });

    after(async () => {
        setGoogleExchangeMock(null);
        if (origClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
        else process.env.GOOGLE_CLIENT_ID = origClientId;
        if (origClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
        else process.env.GOOGLE_CLIENT_SECRET = origClientSecret;
        if (origCallbackUrl === undefined) delete process.env.GOOGLE_CALLBACK_URL;
        else process.env.GOOGLE_CALLBACK_URL = origCallbackUrl;
        await teardownSuite();
    });

    beforeEach(() => {
        setGoogleExchangeMock(null);
        clearTestOutbox();
        process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
        process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
        delete process.env.GOOGLE_CALLBACK_URL;
    });

    it('reports Google provider availability and redirects with not_configured when missing credentials', async () => {
        delete process.env.GOOGLE_CLIENT_ID;
        delete process.env.GOOGLE_CLIENT_SECRET;

        const disabledProv = await request(app).get('/api/auth/providers');
        assert.equal(disabledProv.status, 200);
        assert.equal(disabledProv.body.google, false);

        const unconfiguredStart = await request(app).get('/api/auth/google');
        assert.equal(unconfiguredStart.status, 302);
        assert.equal(unconfiguredStart.headers.location, '/login?oauth_error=not_configured');

        process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
        process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';

        const enabledProv = await request(app).get('/api/auth/providers');
        assert.equal(enabledProv.status, 200);
        assert.equal(enabledProv.body.google, true);
    });

    it('starts PKCE OAuth flow, sets HttpOnly state cookie, and sanitizes open redirects', async () => {
        const startRes = await request(app).get('/api/auth/google?next=%2Fsubmit');
        assert.equal(startRes.status, 302);

        const authUrl = new URL(startRes.headers.location);
        assert.equal(authUrl.origin, 'https://accounts.google.com');
        assert.equal(authUrl.pathname, '/o/oauth2/v2/auth');
        assert.equal(authUrl.searchParams.get('response_type'), 'code');
        assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(authUrl.searchParams.get('scope'), 'openid email profile');
        assert.ok(authUrl.searchParams.get('code_challenge'));
        assert.ok(authUrl.searchParams.get('state'));

        const cookies = startRes.headers['set-cookie'] || [];
        const stateCookie = cookies.find((c) => c.startsWith('needit_oauth_state='));
        assert.ok(stateCookie, 'Expected needit_oauth_state cookie');
        assert.match(stateCookie, /HttpOnly/i);
        assert.match(stateCookie, /SameSite=Lax/i);

        // Open-redirect guard on callback via next=//evil.com
        const evilStart = await request(app).get('/api/auth/google?next=//evil.com');
        const evilAuthUrl = new URL(evilStart.headers.location);
        const evilState = evilAuthUrl.searchParams.get('state');
        setGoogleExchangeMock(async () => ({
            sub: 'google-sub-open-redirect',
            email: 'openredirect@example.com',
            email_verified: true,
            given_name: 'Redir',
            name: 'Redir User',
            picture: null
        }));
        const evilCb = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'auth-code-1', state: evilState })
            .set('Cookie', toCookieHeader(evilStart.headers['set-cookie']));
        assert.equal(evilCb.status, 302);
        assert.equal(evilCb.headers.location, '/login?oauth=success&next=%2F');
    });

    it('rejects cancelled flow, missing or mismatched state, and unverified Google emails', async () => {
        const cancelled = await request(app)
            .get('/api/auth/google/callback')
            .query({ error: 'access_denied' });
        assert.equal(cancelled.status, 302);
        assert.equal(cancelled.headers.location, '/login?oauth_error=cancelled');

        const missingCookie = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'abc', state: 'fake-state' });
        assert.equal(missingCookie.status, 302);
        assert.equal(missingCookie.headers.location, '/login?oauth_error=invalid_state');

        const startRes = await request(app).get('/api/auth/google');
        const mismatch = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'abc', state: 'wrong-state-value' })
            .set('Cookie', toCookieHeader(startRes.headers['set-cookie']));
        assert.equal(mismatch.status, 302);
        assert.equal(mismatch.headers.location, '/login?oauth_error=invalid_state');

        const startRes2 = await request(app).get('/api/auth/google');
        const validState = new URL(startRes2.headers.location).searchParams.get('state');
        setGoogleExchangeMock(async () => ({
            sub: 'google-sub-unverified',
            email: 'unverified.google@example.com',
            email_verified: false,
            given_name: 'Unver',
            name: 'Unver'
        }));
        const unverifiedGoogle = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'abc', state: validState })
            .set('Cookie', toCookieHeader(startRes2.headers['set-cookie']));
        assert.equal(unverifiedGoogle.status, 302);
        assert.equal(unverifiedGoogle.headers.location, '/login?oauth_error=unverified_google_email');
    });

    it('creates a new Google account with PKCE verification, safe cookies, password creation, and safe repeat logins', async () => {
        const startRes = await request(app).get('/api/auth/google?next=%2Fsubmit');
        const authUrl = new URL(startRes.headers.location);
        const state = authUrl.searchParams.get('state');
        const codeChallenge = authUrl.searchParams.get('code_challenge');

        let receivedVerifier = null;
        setGoogleExchangeMock(async ({ codeVerifier }) => {
            receivedVerifier = codeVerifier;
            return {
                sub: 'google-sub-cagri-100',
                email: 'Cagri.Sahin@Example.com',
                email_verified: true,
                given_name: 'Çağrı Şahin',
                name: 'Çağrı Şahin',
                picture: 'https://lh3.googleusercontent.com/a/photo123=s96-c'
            };
        });

        const cbRes = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'oauth-code-cagri', state })
            .set('Cookie', toCookieHeader(startRes.headers['set-cookie']));

        assert.equal(cbRes.status, 302);
        assert.equal(cbRes.headers.location, '/login?oauth=success&next=%2Fsubmit');
        assert.ok(receivedVerifier);
        const derivedChallenge = crypto.createHash('sha256').update(receivedVerifier).digest('base64url');
        assert.equal(derivedChallenge, codeChallenge);

        const authCookies = cbRes.headers['set-cookie'] || [];
        assert.ok(authCookies.some((c) => c.startsWith('needit_token=') && /HttpOnly/i.test(c)));
        assert.ok(authCookies.some((c) => c.startsWith('needit_refresh=') && /HttpOnly/i.test(c)));

        const refreshRes = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', toCookieHeader(authCookies));
        assert.equal(refreshRes.status, 200);
        assert.ok(refreshRes.body.token);
        const createdUser = refreshRes.body.user;
        assert.match(createdUser.username, /^[a-zA-Z0-9_]{3,24}$/);
        assert.equal(createdUser.email, 'cagri.sahin@example.com');
        assert.equal(createdUser.email_verified, true);
        assert.equal(createdUser.has_password, false);
        assert.equal(createdUser.google_linked, true);
        assert.equal(createdUser.onboarding_completed, false);
        assert.equal(createdUser.avatar_url, 'https://lh3.googleusercontent.com/a/photo123=s96-c');

        const exportRes = await request(app)
            .get('/api/users/me/export')
            .set('Authorization', `Bearer ${refreshRes.body.token}`);
        assert.equal(exportRes.status, 200);
        assert.equal(exportRes.body.profile.google_linked, true);
        assert.equal(exportRes.body.profile.has_password, false);
        assert.equal(exportRes.body.profile.onboarding_completed, false);
        assert.equal(exportRes.body.profile.google_id, undefined);

        const pubRes = await request(app).get(`/api/users/profile/${encodeURIComponent(createdUser.username)}`);
        assert.equal(pubRes.status, 200);
        assert.equal(pubRes.body.email, undefined);
        assert.equal(pubRes.body.google_id, undefined);

        // Google-only user sets an initial password without currentPassword
        const setPassRes = await request(app)
            .put('/api/auth/password')
            .set('Authorization', `Bearer ${refreshRes.body.token}`)
            .send({ newPassword: 'MyNewPassword123' });
        assert.equal(setPassRes.status, 200);
        assert.equal(setPassRes.body.has_password, true);

        // Subsequent password change MUST require valid currentPassword
        const missingCurrent = await request(app)
            .put('/api/auth/password')
            .set('Authorization', `Bearer ${refreshRes.body.token}`)
            .send({ newPassword: 'AnotherPassword123' });
        assert.equal(missingCurrent.status, 400);

        const passwordLogin = await request(app)
            .post('/api/auth/login')
            .send({ username: createdUser.username, password: 'MyNewPassword123' });
        assert.equal(passwordLogin.status, 200);
        assert.equal(passwordLogin.body.user.has_password, true);
        assert.equal(passwordLogin.body.user.google_linked, true);

        // Repeat Google sign-in logs into exact same user ID
        const repeatStart = await request(app).get('/api/auth/google');
        const repeatState = new URL(repeatStart.headers.location).searchParams.get('state');
        const repeatCb = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'oauth-code-repeat', state: repeatState })
            .set('Cookie', toCookieHeader(repeatStart.headers['set-cookie']));
        assert.equal(repeatCb.status, 302);
        const repeatRefresh = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', toCookieHeader(repeatCb.headers['set-cookie']));
        assert.equal(repeatRefresh.status, 200);
        assert.equal(repeatRefresh.body.user.id, createdUser.id);
    });

    it('drops non-Google avatar URLs cleanly on sign-up', async () => {
        const startRes = await request(app).get('/api/auth/google');
        const state = new URL(startRes.headers.location).searchParams.get('state');
        setGoogleExchangeMock(async () => ({
            sub: 'google-sub-evil-avatar',
            email: 'avatarcheck@example.com',
            email_verified: true,
            given_name: 'Avatar',
            name: 'Avatar Check',
            picture: 'https://evil.example.com/tracker.png'
        }));

        const cbRes = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'oauth-code-avatar', state })
            .set('Cookie', toCookieHeader(startRes.headers['set-cookie']));
        assert.equal(cbRes.status, 302);
        const refreshRes = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', toCookieHeader(cbRes.headers['set-cookie']));
        assert.equal(refreshRes.status, 200);
        assert.equal(refreshRes.body.user.avatar_url, null);
    });

    it('rejects linking unverified local account and links verified local account cleanly', async () => {
        const reg = await request(app)
            .post('/api/auth/register')
            .send({
                username: 'local_link_user',
                email: 'LinkTarget@Example.com',
                password: 'LocalPassword123'
            });
        assert.equal(reg.status, 201);
        const verifyToken = extractVerifyToken(getTestOutbox()[0]?.text);
        assert.ok(verifyToken);

        // Before verification -> blocked against pre-hijacking
        const startUnver = await request(app).get('/api/auth/google');
        const stateUnver = new URL(startUnver.headers.location).searchParams.get('state');
        setGoogleExchangeMock(async () => ({
            sub: 'google-sub-hijack-check',
            email: 'linktarget@example.com',
            email_verified: true,
            given_name: 'Link',
            name: 'Link User',
            picture: null
        }));
        const blockedCb = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'code-blocked', state: stateUnver })
            .set('Cookie', toCookieHeader(startUnver.headers['set-cookie']));
        assert.equal(blockedCb.status, 302);
        assert.equal(blockedCb.headers.location, '/login?oauth_error=unverified_account');

        // Verify local account first
        const verifyRes = await request(app)
            .post('/api/auth/verify-email')
            .send({ token: verifyToken });
        assert.equal(verifyRes.status, 200);

        // Now Google sign-in links safely to the same user ID and preserves has_password=true
        const startVer = await request(app).get('/api/auth/google');
        const stateVer = new URL(startVer.headers.location).searchParams.get('state');
        const linkedCb = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'code-linked', state: stateVer })
            .set('Cookie', toCookieHeader(startVer.headers['set-cookie']));
        assert.equal(linkedCb.status, 302);
        assert.equal(linkedCb.headers.location, '/login?oauth=success&next=%2F');

        const linkedRefresh = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', toCookieHeader(linkedCb.headers['set-cookie']));
        assert.equal(linkedRefresh.status, 200);
        assert.equal(linkedRefresh.body.user.id, reg.body.id);
        assert.equal(linkedRefresh.body.user.username, 'local_link_user');
        assert.equal(linkedRefresh.body.user.has_password, true);
        assert.equal(linkedRefresh.body.user.google_linked, true);
        assert.equal(linkedRefresh.body.user.onboarding_completed, true);
    });

    it('supports username availability check and onboarding completion with starter community membership', async () => {
        // Seed a community using an existing verified user token
        const ownerLogin = await request(app)
            .post('/api/auth/login')
            .send({ username: 'local_link_user', password: 'LocalPassword123' });
        assert.equal(ownerLogin.status, 200);

        const commRes = await request(app)
            .post('/api/communities')
            .set('Authorization', `Bearer ${ownerLogin.body.token}`)
            .send({
                name: 'yazilim_tr',
                display_name: 'Yazılım Türkiye',
                description: 'Kodlama ve teknoloji topluluğu'
            });
        assert.equal(commRes.status, 201);

        // New Google user lands with onboarding_completed=false
        const startRes = await request(app).get('/api/auth/google');
        const state = new URL(startRes.headers.location).searchParams.get('state');
        setGoogleExchangeMock(async () => ({
            sub: 'google-sub-onboard-1',
            email: 'onboard.user@example.com',
            email_verified: true,
            given_name: 'Deniz',
            name: 'Deniz Kaya',
            picture: null
        }));

        const cbRes = await request(app)
            .get('/api/auth/google/callback')
            .query({ code: 'oauth-code-onboard', state })
            .set('Cookie', toCookieHeader(startRes.headers['set-cookie']));
        assert.equal(cbRes.status, 302);

        const refreshRes = await request(app)
            .post('/api/auth/refresh')
            .set('Cookie', toCookieHeader(cbRes.headers['set-cookie']));
        assert.equal(refreshRes.status, 200);
        assert.equal(refreshRes.body.user.onboarding_completed, false);
        const token = refreshRes.body.token;
        const initialUsername = refreshRes.body.user.username;

        // Availability checks
        const ownAvail = await request(app)
            .get(`/api/auth/username-available?username=${encodeURIComponent(initialUsername)}`)
            .set('Authorization', `Bearer ${token}`);
        assert.equal(ownAvail.status, 200);
        assert.equal(ownAvail.body.available, true);
        assert.equal(ownAvail.body.isCurrent, true);

        const freshAvail = await request(app)
            .get('/api/auth/username-available?username=deniz_custom')
            .set('Authorization', `Bearer ${token}`);
        assert.equal(freshAvail.status, 200);
        assert.equal(freshAvail.body.available, true);
        assert.equal(freshAvail.body.isCurrent, false);

        const reservedAvail = await request(app)
            .get('/api/auth/username-available?username=admin')
            .set('Authorization', `Bearer ${token}`);
        assert.equal(reservedAvail.status, 200);
        assert.equal(reservedAvail.body.available, false);

        const takenAvail = await request(app)
            .get('/api/auth/username-available?username=LOCAL_LINK_USER')
            .set('Authorization', `Bearer ${token}`);
        assert.equal(takenAvail.status, 200);
        assert.equal(takenAvail.body.available, false);

        // Reject reserved and duplicate in POST /onboarding
        const badReserved = await request(app)
            .post('/api/auth/onboarding')
            .set('Authorization', `Bearer ${token}`)
            .send({ username: 'admin', bio: 'test', communities: [] });
        assert.equal(badReserved.status, 400);

        const badTaken = await request(app)
            .post('/api/auth/onboarding')
            .set('Authorization', `Bearer ${token}`)
            .send({ username: 'LOCAL_LINK_USER', bio: 'test', communities: [] });
        assert.equal(badTaken.status, 409);

        // Complete onboarding cleanly
        const okOnboard = await request(app)
            .post('/api/auth/onboarding')
            .set('Authorization', `Bearer ${token}`)
            .send({
                username: 'deniz_custom',
                bio: 'Merhaba Needit!',
                communities: ['yazilim_tr']
            });
        assert.equal(okOnboard.status, 200);
        assert.equal(okOnboard.body.user.username, 'deniz_custom');
        assert.equal(okOnboard.body.user.bio, 'Merhaba Needit!');
        assert.equal(okOnboard.body.user.onboarding_completed, true);
        assert.equal(okOnboard.body.joinedCount, 1);
        assert.ok(okOnboard.body.token);

        const newMe = await request(app)
            .get('/api/auth/me')
            .set('Authorization', `Bearer ${okOnboard.body.token}`);
        assert.equal(newMe.status, 200);
        assert.equal(newMe.body.username, 'deniz_custom');
        assert.equal(newMe.body.onboarding_completed, true);

        const commDetail = await request(app)
            .get('/api/communities/yazilim_tr')
            .set('Authorization', `Bearer ${okOnboard.body.token}`);
        assert.equal(commDetail.status, 200);
        assert.equal(commDetail.body.user_role, 'member');

        // Re-running onboarding must fail
        const secondTry = await request(app)
            .post('/api/auth/onboarding')
            .set('Authorization', `Bearer ${okOnboard.body.token}`)
            .send({ username: 'deniz_again', bio: '', communities: [] });
        assert.equal(secondTry.status, 400);
    });
});
