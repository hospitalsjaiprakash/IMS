const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const platformHubController = require('../controllers/platformHubController');

router.get('/hub-summary', authenticate, platformHubController.getHubSummary);
router.get('/suo-moto-access', authenticate, platformHubController.checkSuoMotoAccess);

module.exports = router;
