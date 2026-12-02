const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { PORT, NODE_ENV, CORS_ORIGIN } = require('./config/env');
const { initDb } = require('./db/database');
const { initSocket } = require('./socket');
const errorHandler = require('./middleware/errorHandler');

const app = express();
const server = http.createServer(app);

const corsOptions = {
    origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((s) => s.trim()),
    credentials: true
};

const io = initSocket(server, corsOptions);
app.set('io', io);

// Security Headers
app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: [
                    "'self'",
                    'https://cdn.jsdelivr.net',
                    'https://cdn.quilljs.com',
                    'https://cdnjs.cloudflare.com'
                ],
                styleSrc: [
                    "'self'",
                    "'unsafe-inline'",
                    'https://cdn.jsdelivr.net',
                    'https://cdn.quilljs.com',
                    'https://cdnjs.cloudflare.com',
                    'https://fonts.googleapis.com'
                ],
                fontSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://fonts.gstatic.com', 'data:'],
                imgSrc: ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com', 'https://api.dicebear.com'],
                mediaSrc: ["'self'", 'blob:', 'https://res.cloudinary.com'],
                connectSrc: ["'self'", 'ws:', 'wss:'],
                objectSrc: ["'none'"],
                upgradeInsecureRequests: null
            }
        }
    })
);

app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

if (NODE_ENV !== 'test') {
    const apiLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 400,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Çok fazla istek gönderildi. Lütfen biraz bekleyin.' }
    });
    const authLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 30,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Çok fazla kimlik doğrulama denemesi. Lütfen daha sonra tekrar deneyin.' }
    });
    app.use('/api', apiLimiter);
    app.use('/api/auth/login', authLimiter);
    app.use('/api/auth/register', authLimiter);
}

// Static assets & DOMPurify vendor script
app.get('/vendor/purify.min.js', (_req, res) => {
    res.sendFile(path.join(__dirname, 'node_modules', 'dompurify', 'dist', 'purify.min.js'));
});
app.use(express.static(path.join(__dirname, 'public')));

// API Routes
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/communities', require('./routes/communities'));
app.use('/api/posts', require('./routes/posts'));
app.use('/api/comments', require('./routes/comments'));
app.use('/api/dm', require('./routes/dm'));
app.use('/api/notifications', require('./routes/notifications'));

// 404 for unknown API paths
app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API uç noktası bulunamadı.' });
});

// Centralized Error Handler
app.use(errorHandler);

async function startServer(listenPort = PORT) {
    await initDb();
    return new Promise((resolve) => {
        server.listen(listenPort, () => {
            if (NODE_ENV !== 'test') {
                console.log(`Needit server running on http://localhost:${listenPort}`);
            }
            resolve(server);
        });
    });
}

if (require.main === module) {
    startServer().catch((err) => {
        console.error('Failed to start server:', err);
        process.exit(1);
    });
}

module.exports = {
    app,
    server,
    io,
    startServer
};
