const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
const { DATABASE_URL, NODE_ENV, DEV_IN_MEMORY_DB } = require('../config/env');

// Interpret any legacy naive TIMESTAMP (without time zone, OID 1114) as UTC instead of local OS timezone.
types.setTypeParser(types.builtins.TIMESTAMP, (val) => {
    if (!val) return null;
    const normalized = val.includes('T') ? val : val.replace(' ', 'T');
    const hasTz = /[zZ]|[+-]\d{2}(:?\d{2})?$/.test(normalized);
    return new Date(hasTz ? normalized : `${normalized}Z`);
});

let activeBackend = null;
let initPromise = null;

function createPgBackend() {
    const pgPool = new Pool({
        connectionString: DATABASE_URL,
        ssl: NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
    });

    return {
        isInMemory: false,
        async query(sql, params) {
            return pgPool.query(sql, params);
        },
        async connect() {
            const client = await pgPool.connect();
            client.execMigration = (sql) => client.query(sql);
            return client;
        },
        async end() {
            await pgPool.end();
        }
    };
}

async function createPgliteBackend() {
    const { PGlite } = await import('@electric-sql/pglite');
    const pglite = new PGlite();
    await pglite.waitReady;

    // Serialize transaction clients on the single PGlite connection so BEGIN/COMMIT never interleave.
    let lockQueue = Promise.resolve();
    const acquireLock = () => {
        let release;
        const next = new Promise((resolve) => {
            release = resolve;
        });
        const prev = lockQueue;
        lockQueue = prev.then(() => next);
        return prev.then(() => release);
    };

    const normalizeResult = (res) => ({
        rows: res.rows || [],
        rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0)
    });

    return {
        isInMemory: true,
        async query(sql, params) {
            const release = await acquireLock();
            try {
                const res = await pglite.query(sql, params);
                return normalizeResult(res);
            } finally {
                release();
            }
        },
        async connect() {
            const release = await acquireLock();
            let released = false;
            return {
                async query(sql, params) {
                    const res = await pglite.query(sql, params);
                    return normalizeResult(res);
                },
                async execMigration(sql) {
                    await pglite.exec(sql);
                },
                release() {
                    if (!released) {
                        released = true;
                        release();
                    }
                }
            };
        },
        async end() {
            await pglite.close();
        }
    };
}

async function ensureBackend() {
    if (activeBackend) return activeBackend;
    if (DEV_IN_MEMORY_DB) {
        activeBackend = await createPgliteBackend();
    } else {
        activeBackend = createPgBackend();
    }
    return activeBackend;
}

async function runMigrations(backend) {
    const migrationsDir = path.join(__dirname, 'migrations');
    const files = fs.readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

    const client = await backend.connect();
    try {
        try {
            await client.query('CREATE SCHEMA IF NOT EXISTS public');
        } catch (err) {
            if (err?.code !== '42501') throw err;
        }

        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                filename VARCHAR(255) PRIMARY KEY,
                applied_at TIMESTAMPTZ DEFAULT NOW()
            )
        `);

        const appliedRes = await client.query('SELECT filename FROM schema_migrations');
        const applied = new Set(appliedRes.rows.map((r) => r.filename));

        for (const file of files) {
            if (applied.has(file)) continue;
            const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            await client.query('BEGIN');
            try {
                if (typeof client.execMigration === 'function') {
                    await client.execMigration(sql);
                } else {
                    await client.query(sql);
                }
                await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
                await client.query('COMMIT');
            } catch (err) {
                await client.query('ROLLBACK');
                throw err;
            }
        }
    } finally {
        client.release();
    }
}

async function initDb() {
    if (!initPromise) {
        initPromise = (async () => {
            const backend = await ensureBackend();
            await runMigrations(backend);
            if (NODE_ENV !== 'test') {
                console.log(
                    backend.isInMemory
                        ? '[db] In-memory PostgreSQL (PGlite) initialized and migrated.'
                        : '[db] PostgreSQL connected and migrated.'
                );
            }
            return backend;
        })().catch((err) => {
            initPromise = null;
            throw err;
        });
    }
    return initPromise;
}

async function closeDb() {
    if (activeBackend) {
        const b = activeBackend;
        activeBackend = null;
        initPromise = null;
        await b.end();
    }
}

async function resetTestDb() {
    if (!DEV_IN_MEMORY_DB) {
        throw new Error('resetTestDb is only allowed in in-memory/test mode.');
    }
    await closeDb();
    return initDb();
}

const pool = {
    async query(sql, params) {
        const backend = await ensureBackend();
        return backend.query(sql, params);
    },
    async connect() {
        const backend = await ensureBackend();
        return backend.connect();
    },
    async end() {
        return closeDb();
    }
};

module.exports = {
    pool,
    initDb,
    closeDb,
    resetTestDb,
    runMigrations
};
