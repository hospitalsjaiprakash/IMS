const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const letterTemplatesController = require('../controllers/letterTemplatesController');

// Active letter templates for IMC, Management, and System Admin letter drafting
router.get('/active', authenticate, letterTemplatesController.getActiveLetterTemplates);

module.exports = router;
