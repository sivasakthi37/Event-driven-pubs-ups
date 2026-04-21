require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const logger = require('./utils/logger');
const { connectDatabase, disconnectDatabase } = require('./config/database');
const { ensureTopicsAndSubscriptions } = require('./config/pubsub');
const { startBiometricSubscriber, stopBiometricSubscriber } = require('./services/pubsubService');

const authRoutes = require('./routes/auth');
const biometricRoutes = require('./routes/biometric');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('combined', {
  stream: { write: (message) => logger.http(message.trim()) },
}));

const globalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests' },
});
app.use(globalLimiter);

app.get('/health', (req, res) => {
  res.status(200).json({
    success: true,
    status: 'healthy',
    version: process.env.npm_package_version || '1.0.0',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/biometric', biometricRoutes);

app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

app.use((err, req, res, next) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ success: false, message: 'Internal server error' });
});

async function bootstrap() {
  try {
    logger.info('Starting ESSL Biometric Server...');

    await connectDatabase();

    await ensureTopicsAndSubscriptions();

    await startBiometricSubscriber();

    const server = app.listen(PORT, () => {
      logger.info(`Server running on port ${PORT}`, { port: PORT, env: process.env.NODE_ENV });
    });

    async function shutdown(signal) {
      logger.info(`${signal} received. Shutting down gracefully...`);
      server.close(async () => {
        await stopBiometricSubscriber();
        await disconnectDatabase();
        logger.info('Shutdown complete');
        process.exit(0);
      });

      setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
      }, 15000);
    }

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    process.on('uncaughtException', (error) => {
      logger.error('Uncaught exception', { error: error.message, stack: error.stack });
      shutdown('uncaughtException');
    });

    process.on('unhandledRejection', (reason) => {
      logger.error('Unhandled rejection', { reason: String(reason) });
    });
  } catch (error) {
    logger.error('Bootstrap failed', { error: error.message });
    process.exit(1);
  }
}

bootstrap();
