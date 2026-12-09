const path = require('path');
const { execFileSync } = require('child_process');
const { Client } = require('pg');
const { DATABASE_URL, NODE_ENV, DEV_IN_MEMORY_DB } = require('../config/env');
const { initDb, pool, closeDb } = require('./database');

const force = process.argv.includes('--force') || process.env.ALLOW_DB_RESET === 'true';
const withSeed = process.argv.includes('--seed');

function buildClientConfig(connStr) {
    return NODE_ENV === 'production'
        ? { connectionString: connStr, ssl: { rejectUnauthorized: false } }
        : { connectionString: connStr };
}

async function ensureDatabaseExists(connStr) {
    const client = new Client(buildClientConfig(connStr));
    try {
        await client.connect();
        return client;
    } catch (err) {
        if (err?.code !== '3D000') {
            throw err;
        }

        const parsed = new URL(connStr);
        const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        if (!/^[a-zA-Z0-9_-]{1,63}$/.test(dbName)) {
            throw new Error(`Gecersiz veritabani adi: ${dbName}`);
        }

        parsed.pathname = '/postgres';
        const maintClient = new Client(buildClientConfig(parsed.toString()));
        try {
            await maintClient.connect();
            await maintClient.query(`CREATE DATABASE "${dbName}"`);
            console.log(`[db:reset] "${dbName}" veritabani yeniden olusturuldu.`);
        } catch (createErr) {
            console.error(`[db:reset] "${dbName}" veritabani bulunamadi ve otomatik olusturulamadi; saglayici panelinden bos veritabanini yeniden olusturun.`);
            throw createErr;
        } finally {
            await maintClient.end().catch(() => {});
        }

        const nextClient = new Client(buildClientConfig(connStr));
        await nextClient.connect();
        return nextClient;
    }
}

(async () => {
    if (NODE_ENV === 'production' && !force) {
        console.error('[db:reset] Guvenlik nedeniyle production ortaminda sifirlama engellendi. Devam etmek icin: npm run db:reset -- --force');
        process.exit(1);
    }

    if (DEV_IN_MEMORY_DB) {
        await initDb();
        console.log('[db:reset] In-memory DB baslatildi ve temizlendi.');
        await closeDb();
        if (withSeed) {
            execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'seed.js')], { stdio: 'inherit' });
        }
        process.exit(0);
    }

    let adminClient;
    try {
        adminClient = await ensureDatabaseExists(DATABASE_URL);
        await adminClient.query('DROP SCHEMA IF EXISTS public CASCADE');
        await adminClient.query('CREATE SCHEMA public');
        await adminClient.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
        try {
            await adminClient.query('GRANT ALL ON SCHEMA public TO public');
        } catch {
            // ignore on restricted managed PostgreSQL roles
        }
        await adminClient.end();
        adminClient = null;

        await initDb();
        const migRes = await pool.query('SELECT COUNT(*)::int AS count FROM schema_migrations');
        const tblRes = await pool.query("SELECT COUNT(*)::int AS count FROM pg_tables WHERE schemaname = 'public'");
        const mCount = migRes.rows[0]?.count ?? 0;
        const tCount = tblRes.rows[0]?.count ?? 0;
        console.log(`[db:reset] Veritabani sifirlandi ve migrasyonlar uygulandi (migrations=${mCount}, tables=${tCount}).`);
        await closeDb();

        if (withSeed) {
            execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'seed.js')], { stdio: 'inherit' });
        }
        process.exit(0);
    } catch (err) {
        console.error('[db:reset] Sifirlama basarisiz:', err);
        if (adminClient) {
            await adminClient.end().catch(() => {});
        }
        await closeDb().catch(() => {});
        process.exit(1);
    }
})();
