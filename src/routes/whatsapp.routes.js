'use strict';

const express = require('express');
const authenticate = require('../middlewares/auth.middleware');
const { uploadSingleFile } = require('../middlewares/upload.middleware');
const whatsappController = require('../controllers/whatsapp.controller');

const router = express.Router();

// Authentication runs before Multer so rejected requests never buffer uploads.
router.use(authenticate);

router.get('/status', whatsappController.getStatus);
router.get('/qr', whatsappController.getQrPage);
router.get('/groups', whatsappController.getGroups);
router.post('/groups/join', whatsappController.joinGroup);
router.post('/send-message', whatsappController.sendMessage);
router.post('/send-file', uploadSingleFile, whatsappController.sendFile);

module.exports = router;
