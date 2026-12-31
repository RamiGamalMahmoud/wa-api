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

class WhatsAppNotConnectedError extends Error {
    constructor() {
        super('WhatsApp is not connected.');
        this.name = 'WhatsAppNotConnectedError';
        this.code = 'WHATSAPP_NOT_CONNECTED';
    }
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

    _toJid(phone) {
        return `${phone}@s.whatsapp.net`;
    }

    /**
     * Sends a plain text message to a phone number containing only digits.
     */
    async sendTextMessage(phone, message) {
        const sock = this._getActiveSocket();

        return sock.sendMessage(this._toJid(phone), {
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
    async sendFileMessage(phone, fileBuffer, mimetype, fileName, caption) {
        if (!Buffer.isBuffer(fileBuffer)) {
            throw new TypeError('fileBuffer must be a Buffer.');
        }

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

        return sock.sendMessage(this._toJid(phone), content);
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

module.exports = whatsappService;
