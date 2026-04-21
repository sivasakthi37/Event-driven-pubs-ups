const { PubSub } = require('@google-cloud/pubsub');
const logger = require('../utils/logger');

let pubsubClient = null;

function getPubSubClient() {
  if (!pubsubClient) {
    const options = {
      projectId: process.env.GCP_PROJECT_ID,
    };

    if (process.env.GCP_KEY_FILE_PATH) {
      options.keyFilename = process.env.GCP_KEY_FILE_PATH;
    }

    pubsubClient = new PubSub(options);
    logger.info('PubSub client initialized', { projectId: process.env.GCP_PROJECT_ID });
  }
  return pubsubClient;
}

const TOPICS = {
  BIOMETRIC_INGEST: process.env.PUBSUB_INGEST_TOPIC || 'biometric-ingest',
  BIOMETRIC_ACK: process.env.PUBSUB_ACK_TOPIC || 'biometric-ack',
};

const SUBSCRIPTIONS = {
  BIOMETRIC_INGEST: process.env.PUBSUB_INGEST_SUBSCRIPTION || 'biometric-ingest-sub',
};

async function ensureTopicsAndSubscriptions() {
  const client = getPubSubClient();

  for (const [key, topicName] of Object.entries(TOPICS)) {
    try {
      const [exists] = await client.topic(topicName).exists();
      if (!exists) {
        await client.createTopic(topicName);
        logger.info(`Created Pub/Sub topic: ${topicName}`);
      } else {
        logger.info(`Pub/Sub topic exists: ${topicName}`);
      }
    } catch (error) {
      logger.error(`Failed to ensure topic ${topicName}`, { error: error.message });
      throw error;
    }
  }

  try {
    const ingestTopic = client.topic(TOPICS.BIOMETRIC_INGEST);
    const subName = SUBSCRIPTIONS.BIOMETRIC_INGEST;
    const [subExists] = await ingestTopic.subscription(subName).exists();
    if (!subExists) {
      await ingestTopic.createSubscription(subName, {
        ackDeadlineSeconds: 60,
        retryPolicy: {
          minimumBackoff: { seconds: 10 },
          maximumBackoff: { seconds: 600 },
        },
        deadLetterPolicy: {
          deadLetterTopic: client.topic(`${TOPICS.BIOMETRIC_INGEST}-dead-letter`).name,
          maxDeliveryAttempts: 5,
        },
      });
      logger.info(`Created Pub/Sub subscription: ${subName}`);
    } else {
      logger.info(`Pub/Sub subscription exists: ${subName}`);
    }
  } catch (error) {
    logger.warn('Could not create subscription with dead-letter (may need DLQ topic first). Retrying without DLQ.', { error: error.message });
    try {
      const ingestTopic = client.topic(TOPICS.BIOMETRIC_INGEST);
      const subName = SUBSCRIPTIONS.BIOMETRIC_INGEST;
      const [subExists] = await ingestTopic.subscription(subName).exists();
      if (!subExists) {
        await ingestTopic.createSubscription(subName, {
          ackDeadlineSeconds: 60,
        });
        logger.info(`Created Pub/Sub subscription (no DLQ): ${subName}`);
      }
    } catch (retryError) {
      logger.error('Failed to ensure subscription', { error: retryError.message });
      throw retryError;
    }
  }
}

module.exports = { getPubSubClient, TOPICS, SUBSCRIPTIONS, ensureTopicsAndSubscriptions };
