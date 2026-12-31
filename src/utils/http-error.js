'use strict';

/**
 * Error type that carries an HTTP status code and a stable application error code.
 * Middleware and controllers throw this; the global error handler formats it.
 */
class HttpError extends Error {
    constructor(statusCode, message, code = 'ERROR') {
        super(message);
        this.name = 'HttpError';
        this.statusCode = statusCode;
        this.code = code;
    }
}

module.exports = HttpError;
