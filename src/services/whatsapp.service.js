'use strict';

const path = require('path');
const QRCode = require('qrcode');
const pino = require('pino');
const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const env = require('../config/env');

const AUTH_DIR = path.join(env.PROJECT_ROOT, 'auth_info_baileys');
const RECONNECT_DELAY_MS = 3000;
const WEBHOOK_TIMEOUT_MS = 10000;
const DEFAULT_MIMETYPE = 'application/octet-stream';
const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]+$/;
const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const WHATSAPP_HOST_PATTERN = /(^|\.)whatsapp\.com(?:[/:?#]|$)/i;

class WhatsAppNotConnectedError extends Error {
    constructor() {
        super('WhatsApp is not connected.');
        this.name = 'WhatsAppNotConnectedError';
        this.code = 'WHATSAPP_NOT_CONNECTED';
    }
}

class WhatsAppTargetError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'WhatsAppTargetError';
        this.code = code;
    }
}

function isInviteLinkCandidate(value) {
    return URL_SCHEME_PATTERN.test(value) || WHATSAPP_HOST_PATTERN.test(value);
}

function getErrorStatus(error) {
    return error?.output?.statusCode ?? error?.statusCode ?? null;
}

function getErrorText(error) {
    if (!error) {
        return '';
    }

    if (typeof error === 'string') {
        return error;
    }

    return [
        error.message,
        error.data?.reason,
        error.output?.payload?.message,
        error.output?.payload?.error,
    ]
        .filter(Boolean)
        .join(' ');
}

function isApprovalRequiredError(error) {
    if (!error) {
        return false;
    }

    const statusCode = getErrorStatus(error);
    if (statusCode === 401 || statusCode === 403) {
        return true;
    }

    return /approv|pending|admin|not-authorized|forbidden/i.test(getErrorText(error));
}

function isAlreadyParticipantError(error) {
    if (!error) {
        return false;
    }

    const statusCode = getErrorStatus(error);
    if (statusCode === 409) {
        return true;
    }

    return /already|participant|member|conflict/i.test(getErrorText(error));
}

/**
 * Extracts the invite code from a WhatsApp group invite link.
 * Query strings and trailing slashes are ignored by URL parsing.
 */
function extractInviteCode(target) {
    const invalidLink = () => new WhatsAppTargetError(
        'INVALID_INVITE_LINK',
        'The WhatsApp group invite link is invalid, expired, or revoked.'
    );

    const value = target.trim();
    const candidate = URL_SCHEME_PATTERN.test(value) ? value : `https://${value}`;

    let url;
    try {
        url = new URL(candidate);
    } catch {
        throw invalidLink();
    }

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw invalidLink();
    }

    const hostname = url.hostname.toLowerCase();
    if (hostname !== 'whatsapp.com' && !hostname.endsWith('.whatsapp.com')) {
        throw invalidLink();
    }

    const segments = url.pathname.split('/').filter(Boolean);
    const inviteCode = segments.length > 0 ? segments[segments.length - 1] : '';

    if (!INVITE_CODE_PATTERN.test(inviteCode)) {
        throw invalidLink();
    }

    return inviteCode;
}

/**
 * Owns every interaction with Baileys: authentication, connection state, QR codes,
 * incoming webhooks, and outgoing messages. It has no dependency on Express.
 */
class WhatsAppService {
    constructor() {
        this._sock = null;
        this._isConnected = false;
        this._qrCodeData = null;
        this._reconnectTimer = null;
        this._connecting = null;
        this._shuttingDown = false;
    }

    /**
     * Returns the public connection state. qrImage is a Data URL or null.
     */
    getStatus() {
        return {
            connected: this._isConnected,
            qrImage: this._qrCodeData,
        };
    }

    /**
     * Creates the Baileys socket. Safe to call more than once: an existing socket
     * or an in-flight connection attempt is reused.
     */
    async connect() {
        if (this._shuttingDown || this._sock) {
            return;
        }

        if (this._connecting) {
            return this._connecting;
        }

        this._connecting = this._connect().finally(() => {
            this._connecting = null;
        });

        return this._connecting;
    }

    async _connect() {
        const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

        const sock = makeWASocket({
            auth: state,
            logger: pino({ level: 'silent' }),
            printQRInTerminal: false,
        });

        this._sock = sock;

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', (update) => {
            this._handleConnectionUpdate(sock, update).catch((error) => {
                console.error('WhatsApp connection update error:', error);
            });
        });

        sock.ev.on('messages.upsert', (event) => {
            this._handleMessagesUpsert(event).catch((error) => {
                console.error('WhatsApp incoming message error:', error);
            });
        });
    }

    async _handleConnectionUpdate(sock, update) {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            try {
                const dataUrl = await QRCode.toDataURL(qr);
                // Ignore a QR generated for a socket that has since been replaced.
                if (this._sock === sock && !this._isConnected) {
                    this._qrCodeData = dataUrl;
                }
            } catch (error) {
                console.error('Failed to generate WhatsApp QR code:', error);
            }
        }

        if (connection === 'open') {
            this._isConnected = true;
            this._qrCodeData = null;
            this._clearReconnectTimer();
            console.log('Connected to WhatsApp.');
            return;
        }

        if (connection === 'close') {
            if (this._sock !== sock) {
                return;
            }

            this._sock = null;
            this._isConnected = false;
            this._qrCodeData = null;

            const statusCode = lastDisconnect?.error?.output?.statusCode;
            if (statusCode === DisconnectReason.loggedOut) {
                console.warn(
                    'WhatsApp session was logged out. Move or remove auth_info_baileys and restart to pair again.'
                );
                return;
            }

            this._scheduleReconnect();
        }
    }

    _scheduleReconnect() {
        if (this._shuttingDown || this._reconnectTimer) {
            return;
        }

        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;

            this.connect().catch((error) => {
                console.error('WhatsApp reconnection failed:', error);
                this._scheduleReconnect();
            });
        }, RECONNECT_DELAY_MS);

        // Do not keep the process alive only for a pending reconnect.
        this._reconnectTimer.unref();
    }

    _clearReconnectTimer() {
        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }
    }

    async _handleMessagesUpsert(event) {
        if (event.type !== 'notify') {
            return;
        }

        for (const msg of event.messages) {
            if (!msg?.key || msg.key.fromMe) {
                continue;
            }

            // Forwarding is isolated per message so a slow webhook cannot block others.
            void this._forwardToWebhook(msg);
        }
    }

    async _forwardToWebhook(msg) {
        if (!env.WEBHOOK_URL) {
            return;
        }

        try {
            const response = await fetch(env.WEBHOOK_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(msg),
                signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
            });

            if (!response.ok) {
                console.error(`Webhook responded with HTTP ${response.status}.`);
            }
        } catch (error) {
            console.error('Webhook delivery failed:', error.message);
        }
    }

    _getActiveSocket() {
        if (!this._isConnected || !this._sock) {
            throw new WhatsAppNotConnectedError();
        }

        return this._sock;
    }

    /**
     * Resolves a phone number, full JID, or group invite link to a WhatsApp JID.
     * Invite links join the group when the account is not already a participant.
     */
    async resolveTargetJid(target) {
        const sock = this._getActiveSocket();

        if (typeof target !== 'string' || target.trim().length === 0) {
            throw new WhatsAppTargetError(
                'INVALID_TARGET',
                'target must be a phone number, a full WhatsApp JID, or a WhatsApp group invite link.'
            );
        }

        const value = target.trim();

        if (isInviteLinkCandidate(value)) {
            return this._resolveInviteJid(sock, value);
        }

        if (value.includes('@')) {
            return value;
        }

        const cleanPhone = value.replace(/\D/g, '');
        if (!cleanPhone) {
            throw new WhatsAppTargetError(
                'INVALID_TARGET',
                'Phone targets must contain at least one digit.'
            );
        }

        return `${cleanPhone}@s.whatsapp.net`;
    }

    async _resolveInviteJid(sock, target) {
        const inviteCode = extractInviteCode(target);

        let groupJid;
        let acceptError = null;

        try {
            groupJid = await sock.groupAcceptInvite(inviteCode);
        } catch (error) {
            acceptError = error;
        }

        if (typeof groupJid === 'string' && groupJid.trim().length > 0) {
            return groupJid.trim();
        }

        let info = null;
        try {
            info = await sock.groupGetInviteInfo(inviteCode);
        } catch {
            info = null;
        }

        // Existing members may still see a group that now requires approval.
        if (info?.id && acceptError && isAlreadyParticipantError(acceptError)) {
            return String(info.id).trim();
        }

        if (isApprovalRequiredError(acceptError) || info?.joinApprovalMode === true) {
            throw new WhatsAppTargetError(
                'GROUP_APPROVAL_REQUIRED',
                'This group requires administrator approval before you can join or send messages.'
            );
        }

        if (info?.id) {
            if (!acceptError) {
                // groupAcceptInvite returned no JID, which can happen when already participating.
                return String(info.id).trim();
            }

            throw new WhatsAppTargetError(
                'GROUP_JOIN_FAILED',
                'Could not join the group from this invite link.'
            );
        }

        throw new WhatsAppTargetError(
            'INVALID_INVITE_LINK',
            'The group invite link is invalid, expired, or revoked.'
        );
    }

    /**
     * Fetches all groups the connected account participates in.
     */
    async getAllGroups() {
        const sock = this._getActiveSocket();
        const groups = await sock.groupFetchAllParticipating();

        return Object.values(groups || {}).map((group) => ({
            id: group.id,
            name: group.subject,
            participantsCount: group.participants?.length || 0,
        }));
    }

    /**
     * Joins a group through an invite link and returns the resolved group JID.
     */
    async joinGroupByLink(inviteLink) {
        if (
            typeof inviteLink !== 'string' ||
            inviteLink.trim().length === 0 ||
            !isInviteLinkCandidate(inviteLink.trim())
        ) {
            throw new WhatsAppTargetError(
                'INVALID_INVITE_LINK',
                'inviteLink must be a WhatsApp group invite link.'
            );
        }

        const groupJid = await this.resolveTargetJid(inviteLink);
        if (!groupJid.endsWith('@g.us')) {
            throw new WhatsAppTargetError(
                'INVALID_INVITE_LINK',
                'The invite link did not resolve to a WhatsApp group.'
            );
        }

        return groupJid;
    }

    /**
     * Sends a plain text message to a phone number, JID, or group invite link.
     */
    async sendTextMessage(target, message) {
        const jid = await this.resolveTargetJid(target);
        const sock = this._getActiveSocket();

        return sock.sendMessage(jid, {
            text: message,
        });
    }

    /**
     * Classifies a MIME type into one of the supported Baileys media kinds.
     */
    _detectMediaType(mimetype) {
        if (mimetype.startsWith('image/')) {
            return 'image';
        }

        if (mimetype.startsWith('video/')) {
            return 'video';
        }

        return 'document';
    }

    /**
     * Sends an in-memory file. Images and videos are sent as native media; every
     * other MIME type is sent as a document.
     */
    async sendFileMessage(target, fileBuffer, mimetype, fileName, caption) {
        if (!Buffer.isBuffer(fileBuffer)) {
            throw new TypeError('fileBuffer must be a Buffer.');
        }

        const jid = await this.resolveTargetJid(target);
        const sock = this._getActiveSocket();
        const normalizedMimetype = String(mimetype || DEFAULT_MIMETYPE).toLowerCase();
        const mediaType = this._detectMediaType(normalizedMimetype);
        const safeCaption = typeof caption === 'string' ? caption : '';
        const safeFileName = fileName || 'file';

        let content;

        if (mediaType === 'image') {
            content = {
                image: fileBuffer,
                mimetype: normalizedMimetype,
                caption: safeCaption,
            };
        } else if (mediaType === 'video') {
            content = {
                video: fileBuffer,
                mimetype: normalizedMimetype,
                caption: safeCaption,
            };
        } else {
            content = {
                document: fileBuffer,
                mimetype: normalizedMimetype,
                fileName: safeFileName,
                caption: safeCaption,
            };
        }

        return sock.sendMessage(jid, content);
    }

    /**
     * Stops reconnect attempts and closes the active socket for a clean shutdown.
     */
    async disconnect() {
        this._shuttingDown = true;
        this._clearReconnectTimer();

        const sock = this._sock;
        this._sock = null;
        this._isConnected = false;
        this._qrCodeData = null;

        if (sock) {
            try {
                await sock.end(undefined);
            } catch (error) {
                console.error('Failed to close the WhatsApp socket cleanly:', error.message);
            }
        }
    }
}

const whatsappService = new WhatsAppService();
whatsappService.WhatsAppNotConnectedError = WhatsAppNotConnectedError;
whatsappService.WhatsAppTargetError = WhatsAppTargetError;

module.exports = whatsappService;
