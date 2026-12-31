'use strict';

const whatsappService = require('../services/whatsapp.service');
const HttpError = require('../utils/http-error');

const { WhatsAppNotConnectedError, WhatsAppTargetError } = whatsappService;
const PHONE_DIGITS_PATTERN = /^\d{7,15}$/;
const PHONE_FORMAT_PATTERN = /^[+\d\s().-]+$/;
const JID_PATTERN = /^[A-Za-z0-9._:-]+@(g\.us|s\.whatsapp\.net)$/;
const URL_SCHEME_PATTERN = /^https?:\/\//i;
const WHATSAPP_HOST_PATTERN = /(^|\.)whatsapp\.com(?:[/:?#]|$)/i;

function invalidTargetError() {
    return new HttpError(
        400,
        'phone (or target/to) must be a phone number, a full WhatsApp JID, or a WhatsApp group invite link.',
        'INVALID_PHONE'
    );
}

function getRawTarget(body) {
    for (const field of ['phone', 'target', 'to']) {
        const value = body?.[field];

        if (typeof value === 'string') {
            if (value.trim().length > 0) {
                return value;
            }
        } else if (value !== undefined && value !== null) {
            return value;
        }
    }

    return undefined;
}

function isInviteLike(value) {
    return URL_SCHEME_PATTERN.test(value) || WHATSAPP_HOST_PATTERN.test(value);
}

function requireTarget(value) {
    if (typeof value !== 'string') {
        throw invalidTargetError();
    }

    const trimmed = value.trim();
    if (!trimmed) {
        throw invalidTargetError();
    }

    // Invite links are parsed and validated by the service.
    if (isInviteLike(trimmed)) {
        return trimmed;
    }

    if (trimmed.includes('@')) {
        if (!JID_PATTERN.test(trimmed)) {
            throw invalidTargetError();
        }

        return trimmed;
    }

    if (!PHONE_FORMAT_PATTERN.test(trimmed)) {
        throw invalidTargetError();
    }

    const cleanPhone = trimmed.replace(/\D/g, '');
    if (!PHONE_DIGITS_PATTERN.test(cleanPhone)) {
        throw invalidTargetError();
    }

    return cleanPhone;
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

    if (error instanceof WhatsAppTargetError) {
        return new HttpError(400, error.message, error.code);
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

async function getGroups(req, res) {
    try {
        const groups = await whatsappService.getAllGroups();

        res.status(200).json({
            success: true,
            count: groups.length,
            groups,
        });
    } catch (error) {
        throw mapServiceError(error);
    }
}

async function joinGroup(req, res) {
    const inviteLink = req.body?.inviteLink;

    if (typeof inviteLink !== 'string' || inviteLink.trim().length === 0) {
        throw new HttpError(
            400,
            'inviteLink must be a non-empty WhatsApp group invite link.',
            'INVALID_INVITE_LINK'
        );
    }

    try {
        const groupId = await whatsappService.joinGroupByLink(inviteLink);
        res.status(200).json({ success: true, groupId });
    } catch (error) {
        throw mapServiceError(error);
    }
}

async function sendMessage(req, res) {
    const target = requireTarget(getRawTarget(req.body));
    const message = requireMessage(req.body?.message);

    try {
        await whatsappService.sendTextMessage(target, message);
    } catch (error) {
        throw mapServiceError(error);
    }

    res.status(200).json({ success: true });
}

async function sendFile(req, res) {
    const target = requireTarget(getRawTarget(req.body));
    const caption = optionalCaption(req.body?.caption);
    const file = req.file;

    if (!file || !Buffer.isBuffer(file.buffer)) {
        throw new HttpError(400, 'A file is required in the "file" field.', 'FILE_REQUIRED');
    }

    const fileName = normalizeFileName(file.originalname);

    try {
        await whatsappService.sendFileMessage(
            target,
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
    getGroups,
    joinGroup,
    sendMessage,
    sendFile,
};
