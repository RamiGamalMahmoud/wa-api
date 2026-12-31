'use strict';

const env = require('./src/config/env');
const app = require('./src/app');
const whatsappService = require('./src/services/whatsapp.service');

const server = app.listen(env.PORT, () => {
    console.log(`Server running on port ${env.PORT} (${env.NODE_ENV}).`);

    whatsappService.connect().catch((error) => {
        console.error('Failed to initialize the WhatsApp connection:', error);
    });
});

let shuttingDown = false;

function shutdown(signal) {
    if (shuttingDown) {
        return;
    }

    shuttingDown = true;
    console.log(`Received ${signal}. Shutting down...`);

    const forceExitTimer = setTimeout(() => {
        console.error('Forced shutdown after timeout.');
        process.exit(1);
    }, 10000);

    forceExitTimer.unref();

    server.close(async (serverError) => {
        try {
            await whatsappService.disconnect();
        } catch (error) {
            console.error('Error while closing WhatsApp:', error);
        }

        clearTimeout(forceExitTimer);

        if (serverError) {
            console.error('Error while closing the HTTP server:', serverError);
            process.exit(1);
        }

        process.exit(0);
    });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
