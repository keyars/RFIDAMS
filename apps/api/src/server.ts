import { buildApp } from './app.js';
import { config } from './config.js';
import { startReminderJob } from './jobs.js';

async function start() {
  const app = await buildApp();
  await app.listen({ port: config.port, host: config.host });
  console.log(`RFIDAMS API listening on http://${config.host}:${config.port}`);
  startReminderJob();
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
