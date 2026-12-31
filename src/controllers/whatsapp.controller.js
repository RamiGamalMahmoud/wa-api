'use strict';

const whatsappService = require('../services/whatsapp.service');
const HttpError = require('../utils/http-error');

const { WhatsAppNotConnectedError } = whatsappService;
const PHONE_PATTERN = /^\+?\d{7,15}$/;

function requirePhone(value) {
    if (typeof value !== 'string') {
        throw new HttpError(
            400,
            'phone must contain 7 to 15 digits, optionally prefixed with +.',
            'INVALID_PHONE'
        );
    }

    const trimmed = value.trim();
    if (!PHONE_PATTERN.test(trimmed)) {
        throw new HttpError(
            400,
            'phone must contain 7 to 15 digits, optionally prefixed with +.',
            'INVALID_PHONE'
        );
    }

    return trimmed.replace(/^\+/, '');
}

function requireMessage(value) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new HttpError(400, 'message must be a non-empty string.', 'INVALID_MESSAGE');
    }

    return value;
}

function optionalCaption(value) {
    if (value === undefined || value === null) {
        return '';
    }

    if (typeof value !== 'string') {
        throw new HttpError(400, 'caption must be a string.', 'INVALID_CAPTION');
    }

    return value;
}

function normalizeFileName(value) {
    const baseName = String(value || 'file').split(/[\\/]/).pop();
    const cleaned = baseName.replace(/[\u0000-\u001f\u007f]/g, '').trim();

    return cleaned || 'file';
}

function mapServiceError(error) {
    if (error instanceof WhatsAppNotConnectedError) {
        return new HttpError(503, error.message, error.code);
    }

    return error;
}

function renderQrPage({ connected, qrImage }) {
    let content;

    if (connected) {
        content = `
            <h1>WhatsApp is connected</h1>
            <p>The session is active. No QR scan is needed.</p>
        `;
    } else if (qrImage) {
        content = `
            <h1>Scan the QR code with WhatsApp</h1>
            <img src="${qrImage}" alt="WhatsApp QR code" width="300" height="300">
            <p>Open WhatsApp, go to Linked devices, and choose Link a device.</p>
        `;
    } else {
        content = `
            <h1>Generating QR code...</h1>
            <p>Refresh this page in a few seconds.</p>
        `;
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>WhatsApp QR</title>
    <style>
        body {
            margin: 0;
            padding: 40px 16px;
            font-family: Arial, sans-serif;
            color: #1f2937;
            background: #f3f4f6;
            text-align: center;
        }
        main {
            max-width: 480px;
            margin: 0 auto;
            padding: 32px;
            background: #ffffff;
            border-radius: 12px;
            box-shadow: 0 8px 24px rgba(0, 0, 0, 0.08);
        }
        h1 {
            margin-top: 0;
            font-size: 24px;
        }
        img {
            display: block;
            margin: 24px auto;
            max-width: 100%;
            height: auto;
        }
        p {
            line-height: 1.5;
        }
    </style>
</head>
<body>
    <main>${content}</main>
</body>
</html>`;
}

function getStatus(req, res) {
    res.set('Cache-Control', 'no-store');
    res.status(200).json(whatsappService.getStatus());
}

function getQrPage(req, res) {
    const status = whatsappService.getStatus();

    res.set('Cache-Control', 'no-store');
    res.status(200).type('html').send(renderQrPage(status));
}

async function sendMessage(req, res) {
    const phone = requirePhone(req.body?.phone);
    const message = requireMessage(req.body?.message);

    try {
        await whatsappService.sendTextMessage(phone, message);
    } catch (error) {
        throw mapServiceError(error);
    }

    res.status(200).json({ success: true });
}

async function sendFile(req, res) {
    const phone = requirePhone(req.body?.phone);
    const caption = optionalCaption(req.body?.caption);
    const file = req.file;

    if (!file || !Buffer.isBuffer(file.buffer)) {
        throw new HttpError(400, 'A file is required in the "file" field.', 'FILE_REQUIRED');
    }

    const fileName = normalizeFileName(file.originalname);

    try {
        await whatsappService.sendFileMessage(
            phone,
            file.buffer,
            file.mimetype,
            fileName,
            caption
        );
    } catch (error) {
        throw mapServiceError(error);
    }

    res.status(200).json({ success: true });
}

module.exports = {
    getStatus,
    getQrPage,
    sendMessage,
    sendFile,
};
