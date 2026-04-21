const express = require('express');
const { query } = require('express-validator');
const { getRecords, healthCheck } = require('../controllers/biometricController');
const { authenticate, requireRole } = require('../middleware/authMiddleware');

const router = express.Router();

router.get('/health', healthCheck);

router.get(
  '/records',
  authenticate,
  [
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('status').optional().isIn(['PENDING', 'PROCESSING', 'SAVED', 'FAILED', 'DUPLICATE']),
    query('deviceId').optional().isString().trim(),
    query('userId').optional().isString().trim(),
  ],
  getRecords
);

module.exports = router;
