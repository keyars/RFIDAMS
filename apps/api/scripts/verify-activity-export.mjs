#!/usr/bin/env node
// Checks an activity log export (JSON) without any help from the system that made it.
// Usage: node verify-activity-export.mjs activity-log-2026-12-06.json
// It recomputes every entry's hash, checks each entry points at the one before it, and lists
// stretches that were left out of the export (a branch manager's export leaves out other branches).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('Give the export file.'); process.exit(2); }
const doc = JSON.parse(readFileSync(file, 'utf8'));
const ZERO = '0'.repeat(64);
let problems = 0;
const omitted = [];
let prev = null;
for (const e of doc.entries) {
  if (prev && e.seq === prev.seq + 1 && e.prevHash !== prev.hash) { console.error(`EV-${e.seq}: does not follow EV-${prev.seq}`); problems++; }
  if (prev && e.seq > prev.seq + 1) omitted.push({ after: prev.seq, through: e.seq - 1 });
  if (!prev && e.seq === 1 && e.prevHash !== ZERO) { console.error('EV-1: wrong start'); problems++; }
  if (doc.proof.completeContent) {
    const canonical = [e.prevHash, e.company, String(e.seq), e.occurredAt, e.actorUserId ?? '', e.actorDeviceId ?? '', e.actorApiKeyId ?? '', e.category, e.module, e.action, e.entityType ?? '', e.entityId ?? '', e.summary, e.beforeText ?? '', e.afterText ?? ''].join('|');
    if (createHash('sha256').update(canonical).digest('hex') !== e.hash) { console.error(`EV-${e.seq}: hash does not match its content`); problems++; }
  }
  prev = e;
}
console.log(`${doc.entries.length} entries${doc.proof.completeContent ? ' (content and links checked)' : ' (links only; before and after values were left out)'}; ${omitted.length} stretches not in this export.`);
if (problems) { console.error(`${problems} problem(s) found.`); process.exit(1); }
console.log('OK');
