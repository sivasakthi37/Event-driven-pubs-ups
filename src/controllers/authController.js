const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { validationResult } = require('express-validator');
const { prisma } = require('../config/database');
const logger = require('../utils/logger');

async function login(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  const { email, password, deviceId } = req.body;

  try {
    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      await prisma.auditLog.create({
        data: { action: 'LOGIN_FAILED', entityId: user.id, entityType: 'User', metadata: { email }, ipAddress: req.ip },
      });
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    if (deviceId) {
      await prisma.device.upsert({
        where: { deviceId },
        update: { userId: user.id, isActive: true, lastSeenAt: new Date() },
        create: { deviceId, userId: user.id, lastSeenAt: new Date() },
      });
    }

    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
    );

    const refreshToken = jwt.sign(
      { userId: user.id },
      process.env.JWT_REFRESH_SECRET,
      { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' }
    );

    await prisma.auditLog.create({
      data: { action: 'LOGIN_SUCCESS', entityId: user.id, entityType: 'User', metadata: { email, deviceId }, ipAddress: req.ip },
    });

    logger.info('User logged in', { userId: user.id, email: user.email, deviceId });

    return res.status(200).json({
      success: true,
      data: {
        token,
        refreshToken,
        expiresIn: process.env.JWT_EXPIRES_IN || '24h',
        user: { id: user.id, email: user.email, name: user.name, role: user.role },
      },
    });
  } catch (error) {
    logger.error('Login error', { error: error.message, email });
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
}

async function refreshToken(req, res) {
  const { refreshToken } = req.body;
  if (!refreshToken) {
    return res.status(400).json({ success: false, message: 'Refresh token required' });
  }

  try {
    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, email: true, role: true, isActive: true },
    });

    if (!user || !user.isActive) {
      return res.status(401).json({ success: false, message: 'User not found or deactivated' });
    }

    const newToken = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
    );

    return res.status(200).json({ success: true, data: { token: newToken } });
  } catch (error) {
    logger.error('Refresh token error', { error: error.message });
    return res.status(401).json({ success: false, message: 'Invalid or expired refresh token' });
  }
}

async function me(req, res) {
  return res.status(200).json({ success: true, data: req.user });
}

module.exports = { login, refreshToken, me };
