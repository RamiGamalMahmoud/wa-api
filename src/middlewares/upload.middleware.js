'use strict';

const multer = require('multer');
const HttpError = require('../utils/http-error');

const MAX_FILE_SIZE = 15 * 1024 * 1024; // 15 MB

// Files stay in memory and are passed straight to Baileys; nothing is written to disk.
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE,
    },
});

const singleFileUpload = upload.single('file');

/**
 * Parses a single multipart file from the "file" field and translates Multer errors
 * into consistent HTTP errors.
 */
function uploadSingleFile(req, res, next) {
    singleFileUpload(req, res, (error) => {
        if (!error) {
            return next();
        }

        if (error instanceof multer.MulterError) {
            if (error.code === 'LIMIT_FILE_SIZE') {
                return next(new HttpError(
                    413,
                    'File is too large. The maximum allowed size is 15MB.',
                    'FILE_TOO_LARGE'
                ));
            }

            return next(new HttpError(
                400,
                `File upload failed: ${error.message}`,
                'UPLOAD_ERROR'
            ));
        }

        return next(error);
    });
}

module.exports = {
    uploadSingleFile,
    MAX_FILE_SIZE,
};
