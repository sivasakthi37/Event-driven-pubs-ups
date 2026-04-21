const { getPubSubClient, TOPICS, SUBSCRIPTIONS } = require('../config/pubsub');
const { saveBiometricRecord } = require('./biometricService');
const logger = require('../utils/logger');

let activeSubscription = null;

async function publishAck({ recordId, userId, deviceId, biometricType, status, isDuplicate, error }) {
  const client = getPubSubClient();
  const topic = client.topic(TOPICS.BIOMETRIC_ACK);

  const payload = {
    recordId,
    userId,
    deviceId,
    biometricType,
    status,
    isDuplicate: isDuplicate || false,
    error: error || null,
    ackedAt: new Date().toISOString(),
  };

  const dataBuffer = Buffer.from(JSON.stringify(payload));
  const attributes = {
    deviceId: deviceId || '',
    userId: userId || '',
    status,
  };

  try {
    const messageId = await topic.publishMessage({ data: dataBuffer, attributes });
    logger.info('ACK published to Pub/Sub', { messageId, recordId, status, deviceId });
    return messageId;
  } catch (err) {
    logger.error('Failed to publish ACK', { error: err.message, recordId });
    throw err;
  }
}

async function processIncomingMessage(message) {
  const messageId = message.id;
  let payload;

  try {
    payload = JSON.parse(message.data.toString());
    logger.info('Received biometric message', { messageId, deviceId: payload.deviceId, userId: payload.userId });
  } catch (parseError) {
    logger.error('Failed to parse message data', { messageId, error: parseError.message });
    message.ack();
    return;
  }

  const { userId, deviceId, biometricType, templateData, capturedAt, rawPayload } = payload;

  if (!userId || !deviceId || !biometricType || !templateData) {
    logger.error('Invalid message payload - missing required fields', { messageId, payload });
    message.ack();
    await publishAck({
      recordId: null,
      userId,
      deviceId,
      biometricType,
      status: 'FAILED',
      error: 'Missing required fields: userId, deviceId, biometricType, templateData',
    }).catch(() => {});
    return;
  }

  try {
    const { isDuplicate, record } = await saveBiometricRecord({
      userId,
      deviceId,
      biometricType,
      templateData,
      capturedAt,
      pubsubMessageId: messageId,
      rawPayload: rawPayload || payload,
    });

    message.ack();

    await publishAck({
      recordId: record.id,
      userId,
      deviceId,
      biometricType,
      status: isDuplicate ? 'DUPLICATE' : 'SAVED',
      isDuplicate,
    });
  } catch (error) {
    logger.error('Failed to process biometric message', { messageId, error: error.message });

    if (error.message.includes('Device not found') || error.message.includes('Device is inactive')) {
      message.ack();
      await publishAck({
        recordId: null,
        userId,
        deviceId,
        biometricType,
        status: 'FAILED',
        error: error.message,
      }).catch(() => {});
    } else {
      message.nack();
    }
  }
}

async function startBiometricSubscriber() {
  const client = getPubSubClient();
  const subscription = client.subscription(SUBSCRIPTIONS.BIOMETRIC_INGEST, {
    flowControl: {
      maxMessages: parseInt(process.env.PUBSUB_MAX_MESSAGES || '10', 10),
    },
  });

  subscription.on('message', processIncomingMessage);

  subscription.on('error', (error) => {
    logger.error('Pub/Sub subscription error', { error: error.message });
  });

  subscription.on('close', () => {
    logger.warn('Pub/Sub subscription closed');
  });

  activeSubscription = subscription;
  logger.info('Biometric Pub/Sub subscriber started', { subscription: SUBSCRIPTIONS.BIOMETRIC_INGEST });
}

async function stopBiometricSubscriber() {
  if (activeSubscription) {
    await activeSubscription.close();
    activeSubscription = null;
    logger.info('Biometric Pub/Sub subscriber stopped');
  }
}

module.exports = { startBiometricSubscriber, stopBiometricSubscriber, publishAck };
