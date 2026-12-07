const { NODE_ENV } = require('../config/env');

function writeLog(level, message, meta = {}) {
    if (NODE_ENV === 'test') return;
    const entry = {
        level,
        time: new Date().toISOString(),
        message,
        ...meta
    };
    const line = JSON.stringify(entry);
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
}

const logger = {
    info: (msg, meta) => writeLog('info', msg, meta),
    warn: (msg, meta) => writeLog('warn', msg, meta),
    error: (msg, meta) => writeLog('error', msg, meta)
};

function requestLogger(req, res, next) {
    if (NODE_ENV === 'test') return next();
    const start = process.hrtime.bigint();
    res.on('finish', () => {
        const durationMs = Number((process.hrtime.bigint() - start) / 1000000n);
        writeLog('info', 'http_request', {
            method: req.method,
            path: req.originalUrl || req.url,
            status: res.statusCode,
            durationMs
        });
    });
    next();
}

module.exports = {
    logger,
    requestLogger
};
