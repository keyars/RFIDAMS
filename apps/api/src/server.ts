import { buildApp } from './app.js';
import { config } from './config.js';
import { startDeviceJobs, startReminderJob, startNotificationJobs, startRetentionJob, startActivityJobs } from './jobs.js';
import { startWebhookJob } from './lib/webhooks.js';
import { startExportWorker } from './reports/exports.js';
import { startScheduler } from './reports/schedules.js';

async function start() {
  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });
  console.log(`RFIDAMS API listening on http://${config.host}:${config.port}`);
  startReminderJob();
  startDeviceJobs();
  startWebhookJob();
  startRetentionJob();
  startNotificationJobs();
  startActivityJobs();
  startExportWorker();
  startScheduler();
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
