'use strict';

const path = require('path');
const dotenv = require('dotenv');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

// Load the .env file from the project root regardless of the working directory.
// Existing host-provided environment variables (for example MonsterASP) take precedence.
dotenv.config({ path: path.join(PROJECT_ROOT, '.env'), quiet: true });

function parsePort(value) {
    if (value === undefined || value === '') {
        return 3000;
    }

    const port = Number(value);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error(`Invalid PORT value: "${value}"`);
    }

    return port;
}

function parseWebhookUrl(value) {
    if (!value) {
        return '';
    }

    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error('WEBHOOK_URL must be a valid HTTP or HTTPS URL.');
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('WEBHOOK_URL must use the http or https protocol.');
    }

    return url.toString();
}

const nodeEnv = process.env.NODE_ENV || 'development';
const apiKey = process.env.API_KEY || '';

if (nodeEnv === 'production' && !apiKey) {
    throw new Error('API_KEY must be configured when NODE_ENV is "production".');
}

module.exports = {
    PROJECT_ROOT,
    PORT: parsePort(process.env.PORT),
    API_KEY: apiKey,
    WEBHOOK_URL: parseWebhookUrl(process.env.WEBHOOK_URL),
    NODE_ENV: nodeEnv,
};
