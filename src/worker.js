// worker.js — نقطة دخول مستقلة لـ Background Worker
require('dotenv').config();
const provisioningWorker = require('./workers/companyProvisioningWorker');
const { pool } = require('./config/pool');

console.log('[worker] starting standalone provisioning worker...');

provisioningWorker.start();

const shutdown = async (signal) => {
  console.log(`[worker] ${signal} received, shutting down...`);
  try {
    await provisioningWorker.stop();
    await pool.end();
    process.exit(0);
  } catch (err) {
    console.error('[worker] shutdown error:', err);
    process.exit(1);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// منع الـ Worker من إسقاط العملية عند خطأ غير متوقع
process.on('unhandledRejection', (reason) => {
  console.error('[worker] unhandled rejection:', reason);
});