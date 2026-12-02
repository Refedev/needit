const { ZodError } = require('zod');
const multer = require('multer');
const AppError = require('../utils/AppError');

function errorHandler(err, req, res, _next) {
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            error: err.message,
            ...(err.details ? { details: err.details } : {})
        });
    }

    if (err instanceof ZodError) {
        const firstIssue = err.issues && err.issues[0];
        return res.status(400).json({
            error: firstIssue ? firstIssue.message : 'Geçersiz istek verisi.',
            details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
        });
    }

    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'Dosya boyutu sınırı aşıldı.' });
        }
        if (err.code === 'LIMIT_FILE_COUNT') {
            return res.status(400).json({ error: 'En fazla 10 dosya yüklenebilir.' });
        }
        return res.status(400).json({ error: 'Dosya yükleme hatası.' });
    }

    if (err && err.code === '23505') {
        return res.status(409).json({ error: 'Bu kayıt zaten mevcut.' });
    }
    if (err && (err.code === '22P02' || err.code === '23503' || err.code === '23514')) {
        return res.status(400).json({ error: 'Geçersiz veri veya referans.' });
    }

    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Geçersiz JSON gövdesi.' });
    }

    console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
    return res.status(500).json({ error: 'Sunucu hatası oluştu.' });
}

module.exports = errorHandler;
