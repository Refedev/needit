const { initDb, closeDb } = require('./database');

(async () => {
    try {
        await initDb();
        console.log('[migrate] Migrations completed successfully.');
        await closeDb();
        process.exit(0);
    } catch (err) {
        console.error('[migrate] Migration failed:', err);
        process.exit(1);
    }
})();
