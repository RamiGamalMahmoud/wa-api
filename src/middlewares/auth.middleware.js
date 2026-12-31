'use strict';

const crypto = require('crypto');
const env = require('../config/env');
const HttpError = require('../utils/http-error');

/**
 * Compares two strings without leaking their contents or lengths through timing.
 */
function safeEqual(provided, expected) {
    const providedHash = crypto.createHash('sha256').update(String(provided)).digest();
    const expectedHash = crypto.createHash('sha256').update(String(expected)).digest();

    return crypto.timingSafeEqual(providedHash, expectedHash);
}

function isQrRoute(req) {
    const normalizedPath = req.path.replace(/\/+$/, '') || '/';
    return normalizedPath === '/qr';
}

/**
 * Protects the API with the x-api-key header.
 * The QR page is public only in development so it can be opened directly in a browser.
 */
function authenticate(req, res, next) {
    if (env.NODE_ENV === 'development' && isQrRoute(req)) {
        return next();
    }

    if (!env.API_KEY) {
        return next(new HttpError(
            500,
            'API key is not configured on the server.',
            'CONFIG_ERROR'
        ));
    }

    const providedKey = req.get('x-api-key');
    if (!providedKey || !safeEqual(providedKey, env.API_KEY)) {
        return next(new HttpError(
            401,
            'Missing or invalid x-api-key header.',
            'UNAUTHORIZED'
        ));
    }

    return next();
}

module.exports = authenticate;
