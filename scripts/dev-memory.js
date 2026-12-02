process.env.DEV_IN_MEMORY_DB = 'true';
if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'development';
}

const { startServer } = require('../server');

startServer().catch((err) => {
    console.error('Failed to start in-memory server:', err);
    process.exit(1);
});
