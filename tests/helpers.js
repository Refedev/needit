process.env.NODE_ENV = 'test';
process.env.DEV_IN_MEMORY_DB = 'true';
process.env.JWT_SECRET = 'test_secret_key_for_needit_automated_tests_32chars';
if (process.env.COMMUNITY_MIN_KARMA === undefined) process.env.COMMUNITY_MIN_KARMA = '0';
if (process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS === undefined) process.env.COMMUNITY_MIN_ACCOUNT_AGE_DAYS = '0';

const request = require('supertest');
const { app, startServer, server } = require('../server');
const { resetTestDb, closeDb } = require('../db/database');

async function setupSuite() {
    await resetTestDb();
    await startServer(0);
    const addr = server.address();
    return {
        app,
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`
    };
}

async function teardownSuite() {
    await new Promise((resolve) => {
        if (server.listening) {
            server.close(() => resolve());
        } else {
            resolve();
        }
    });
    await closeDb();
}

async function registerAndLogin(username, password = 'Password123!') {
    const reg = await request(app)
        .post('/api/auth/register')
        .send({ username, password });
    if (reg.status !== 201) {
        throw new Error(`Register failed for ${username}: ${reg.status} ${JSON.stringify(reg.body)}`);
    }

    const login = await request(app)
        .post('/api/auth/login')
        .send({ username, password });
    if (login.status !== 200) {
        throw new Error(`Login failed for ${username}: ${login.status} ${JSON.stringify(login.body)}`);
    }

    return {
        token: login.body.token,
        user: login.body.user
    };
}

module.exports = {
    request,
    app,
    setupSuite,
    teardownSuite,
    registerAndLogin
};
