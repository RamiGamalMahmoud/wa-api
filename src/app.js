'use strict';

const express = require('express');
const whatsappRoutes = require('./routes/whatsapp.routes');
const HttpError = require('./utils/http-error');

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

app.use('/api/whatsapp', whatsappRoutes);

// Unknown routes still return the same JSON error shape as every other failure.
app.use((req, res, next) => {
    next(new HttpError(404, 'Route not found.', 'NOT_FOUND'));
});

/**
 * Centralized error handler. Every failure ends up here and is returned as
 * { success: false, error, code } without leaking internals on server errors.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(error, req, res, next) {
    if (res.headersSent) {
        return next(error);
    }

    let statusCode = 500;
    let message = 'Internal server error.';
    let code = 'INTERNAL_ERROR';

    if (error instanceof HttpError) {
        statusCode = error.statusCode;
        message = error.message;
        code = error.code;
    } else if (error?.name === 'MulterError') {
        // Safety net: upload.middleware.js normally translates these first.
        if (error.code === 'LIMIT_FILE_SIZE') {
            statusCode = 413;
            message = 'File is too large. The maximum allowed size is 15MB.';
            code = 'FILE_TOO_LARGE';
        } else {
            statusCode = 400;
            message = `File upload failed: ${error.message}`;
            code = 'UPLOAD_ERROR';
        }
    } else if (error?.type === 'entity.parse.failed') {
        statusCode = 400;
        message = 'Malformed JSON request body.';
        code = 'INVALID_JSON';
    } else if (error?.type === 'entity.too.large') {
        statusCode = 413;
        message = 'Request body is too large.';
        code = 'PAYLOAD_TOO_LARGE';
    } else if (
        Number.isInteger(error?.statusCode) &&
        error.statusCode >= 400 &&
        error.statusCode < 500
    ) {
        statusCode = error.statusCode;
        message = error.expose ? error.message : 'Bad request.';
        code = 'BAD_REQUEST';
    }

    const isExpectedDisconnect = error instanceof HttpError &&
        error.code === 'WHATSAPP_NOT_CONNECTED';

    if (statusCode >= 500 && !isExpectedDisconnect) {
        console.error('Unhandled request error:', error);
    }

    return res.status(statusCode).json({
        success: false,
        error: message,
        code,
    });
}

app.use(errorHandler);

module.exports = app;
