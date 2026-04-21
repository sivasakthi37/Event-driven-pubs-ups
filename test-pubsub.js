require('dotenv').config();
const { PubSub } = require('@google-cloud/pubsub');

const pubsub = new PubSub({
  projectId: process.env.GCP_PROJECT_ID,
  keyFilename: process.env.GCP_KEY_FILE_PATH,
});

const INGEST_TOPIC = process.env.PUBSUB_INGEST_TOPIC || 'biometric-ingest';
const ACK_TOPIC    = process.env.PUBSUB_ACK_TOPIC    || 'biometric-ack';
const ACK_SUB_NAME = 'biometric-ack-test-sub';

async function run() {
  // 1. Create a temporary subscription on the ACK topic to receive response
  const ackTopic = pubsub.topic(ACK_TOPIC);
  let ackSub;
  try {
    [ackSub] = await ackTopic.createSubscription(ACK_SUB_NAME);
    console.log(`[ACK] Created temp subscription: ${ACK_SUB_NAME}`);
  } catch (e) {
    // Subscription already exists — reuse it
    ackSub = ackTopic.subscription(ACK_SUB_NAME);
    console.log(`[ACK] Reusing subscription: ${ACK_SUB_NAME}`);
  }

  // 2. Listen for ACK before publishing (set a 30s timeout)
  const ackPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No ACK received within 30 seconds')), 30000);
    ackSub.on('message', (msg) => {
      clearTimeout(timer);
      const ack = JSON.parse(msg.data.toString());
      console.log('\n[ACK RECEIVED]', JSON.stringify(ack, null, 2));
      msg.ack();
      resolve(ack);
    });
    ackSub.on('error', reject);
  });

  // 3. Publish a biometric ingest message
  const payload = {
    userId: 'a33b357e-8586-41b5-8c33-9984e87566b8', // device@essl.com user ID from seed
    deviceId: 'DEVICE-001',
    biometricType: 'FINGERPRINT',
    templateData: { features: [0.12, 0.45, 0.78, 0.33], quality: 92 },
    capturedAt: new Date().toISOString(),
  };

  const msgId = await pubsub.topic(INGEST_TOPIC).publishMessage({
    data: Buffer.from(JSON.stringify(payload)),
  });
  console.log(`\n[PUBLISHED] Message ID: ${msgId}`);
  console.log('[PAYLOAD]', JSON.stringify(payload, null, 2));
  console.log('\nWaiting for ACK from server...');

  // 4. Wait for ACK
  await ackPromise;

  // 5. Cleanup temp subscription
  await ackSub.delete();
  console.log('\n[DONE] Temp subscription deleted. Test complete.');
  process.exit(0);
}

run().catch((err) => {
  console.error('[ERROR]', err.message);
  process.exit(1);
});
