const { v2: cloudinary } = require('cloudinary');
const multer = require('multer');
const { CLOUDINARY_CONFIGURED, DEV_IN_MEMORY_DB, NODE_ENV } = require('./env');
const AppError = require('../utils/AppError');

if (CLOUDINARY_CONFIGURED) {
    cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET
    });
}

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
const ALLOWED_MEDIA_MIMES = new Set([...IMAGE_MIMES, ...VIDEO_MIMES]);

const mediaFileFilter = (_req, file, cb) => {
    if (ALLOWED_MEDIA_MIMES.has(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new AppError(400, 'Desteklenmeyen dosya formatı. Yalnızca JPG, PNG, GIF, WEBP, MP4, MOV veya WEBM yükleyebilirsiniz.'));
    }
};

const avatarFileFilter = (_req, file, cb) => {
    if (IMAGE_MIMES.has(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new AppError(400, 'Profil fotoğrafı yalnızca JPG, PNG, GIF veya WEBP formatında olabilir.'));
    }
};

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024, // 10MB per file
        files: 10
    },
    fileFilter: mediaFileFilter
});

const uploadSingleAvatar = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB
        files: 1
    },
    fileFilter: avatarFileFilter
});

/**
 * Uploads an in-memory Multer file buffer to Cloudinary.
 * In test/in-memory mode without Cloudinary credentials, encodes small images as data URIs or safe placeholders.
 */
async function uploadBufferToCloudinary(file, folder = 'needit_uploads') {
    if (!file || !file.buffer) {
        throw new AppError(400, 'Geçersiz dosya yüklemesi.');
    }

    const isVideo = VIDEO_MIMES.has(file.mimetype);
    const resourceType = isVideo ? 'video' : 'image';

    if (!CLOUDINARY_CONFIGURED) {
        if (DEV_IN_MEMORY_DB || NODE_ENV === 'test') {
            if (!isVideo && file.buffer.length <= 256 * 1024) {
                const b64 = file.buffer.toString('base64');
                return {
                    url: `data:${file.mimetype};base64,${b64}`,
                    type: resourceType,
                    publicId: null
                };
            }
            return {
                url: `https://res.cloudinary.com/demo/${resourceType}/upload/needit_dev_placeholder.${isVideo ? 'mp4' : 'png'}`,
                type: resourceType,
                publicId: null
            };
        }
        throw new AppError(503, 'Medya yükleme servisi yapılandırılmamış.');
    }

    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
            {
                folder,
                resource_type: resourceType
            },
            (error, result) => {
                if (error || !result) {
                    return reject(new AppError(502, 'Medya yüklenirken hata oluştu.'));
                }
                resolve({
                    url: result.secure_url,
                    type: resourceType,
                    publicId: result.public_id
                });
            }
        );
        stream.end(file.buffer);
    });
}

async function deleteFromCloudinary(publicId, resourceType = 'image') {
    if (!publicId || !CLOUDINARY_CONFIGURED) return;
    try {
        await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
    } catch (err) {
        console.warn('[cloudinary] Failed to delete asset:', publicId, err.message);
    }
}

async function deleteMediaList(mediaUrlRaw, legacyType = 'image') {
    if (!mediaUrlRaw) return;
    let items = [];
    try {
        const parsed = JSON.parse(mediaUrlRaw);
        items = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
        items = [mediaUrlRaw];
    }

    for (const item of items) {
        if (item && typeof item === 'object' && item.publicId) {
            await deleteFromCloudinary(item.publicId, item.type || legacyType || 'image');
        }
    }
}

module.exports = {
    cloudinary,
    upload,
    uploadSingleAvatar,
    uploadBufferToCloudinary,
    deleteFromCloudinary,
    deleteMediaList
};
