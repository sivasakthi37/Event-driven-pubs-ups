const crypto = require('crypto');
const { prisma } = require('../config/database');
const logger = require('../utils/logger');

function hashTemplate(templateData) {
  return crypto.createHash('sha256').update(JSON.stringify(templateData)).digest('hex');
}

async function saveBiometricRecord({ userId, deviceId, biometricType, templateData, capturedAt, pubsubMessageId, rawPayload }) {
  const templateHash = hashTemplate(templateData);

  const existing = await prisma.biometricRecord.findFirst({
    where: { userId, templateHash, biometricType },
  });

  if (existing) {
    logger.warn('Duplicate biometric record detected', { userId, templateHash, biometricType });
    await prisma.biometricRecord.update({
      where: { id: existing.id },
      data: { status: 'DUPLICATE', updatedAt: new Date() },
    });
    return { isDuplicate: true, record: existing };
  }

  const device = await prisma.device.findUnique({ where: { deviceId } });
  if (!device) {
    throw new Error(`Device not found: ${deviceId}`);
  }

  if (!device.isActive) {
    throw new Error(`Device is inactive: ${deviceId}`);
  }

  await prisma.device.update({
    where: { deviceId },
    data: { lastSeenAt: new Date() },
  });

  const record = await prisma.biometricRecord.create({
    data: {
      userId,
      deviceId: device.id,
      biometricType,
      templateHash,
      rawPayload,
      status: 'SAVED',
      pubsubMessageId,
      capturedAt: capturedAt ? new Date(capturedAt) : new Date(),
      processedAt: new Date(),
    },
  });

  logger.info('Biometric record saved', { recordId: record.id, userId, deviceId, biometricType });

  return { isDuplicate: false, record };
}

async function getBiometricRecords({ userId, deviceId, status, page = 1, limit = 20 }) {
  const skip = (page - 1) * limit;
  const where = {};

  if (userId) where.userId = userId;
  if (deviceId) {
    const device = await prisma.device.findUnique({ where: { deviceId } });
    if (device) where.deviceId = device.id;
  }
  if (status) where.status = status;

  const [records, total] = await Promise.all([
    prisma.biometricRecord.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: { device: { select: { deviceId: true, name: true } } },
    }),
    prisma.biometricRecord.count({ where }),
  ]);

  return { records, total, page, limit, totalPages: Math.ceil(total / limit) };
}

module.exports = { saveBiometricRecord, getBiometricRecords };
