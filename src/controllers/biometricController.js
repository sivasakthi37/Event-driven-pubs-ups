const { validationResult } = require('express-validator');
const { getBiometricRecords } = require('../services/biometricService');
const { publishAck } = require('../services/pubsubService');
const logger = require('../utils/logger');

async function getRecords(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { deviceId, status, page, limit } = req.query;
    const userId = req.user.role === 'ADMIN' ? req.query.userId : req.user.id;

    const result = await getBiometricRecords({
      userId,
      deviceId,
      status,
      page: parseInt(page || '1', 10),
      limit: Math.min(parseInt(limit || '20', 10), 100),
    });

    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    logger.error('Get biometric records error', { error: error.message });
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
}

async function healthCheck(req, res) {
  return res.status(200).json({
    success: true,
    data: {
      service: 'biometric-ingestion',
      status: 'healthy',
      timestamp: new Date().toISOString(),
    },
  });
}

module.exports = { getRecords, healthCheck };
