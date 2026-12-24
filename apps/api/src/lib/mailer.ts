import nodemailer, { type Transporter } from 'nodemailer';
import { config } from '../config.js';

let transport: Transporter | null = null;
let override: Transporter | null = null;

/** Tests give their own transport so no real mail is sent. */
export function setMailTransport(t: Transporter | null) {
  override = t;
}

export const emailConfigured = () => Boolean(override || (config.mail.host && config.mail.from));

function get(): Transporter {
  if (override) return override;
  transport ??= nodemailer.createTransport({
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.port === 465,
    auth: config.mail.user ? { user: config.mail.user, pass: config.mail.password } : undefined,
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return transport;
}

/** Plain text only, with a link. No attachments. */
export async function sendMail(to: string, subject: string, text: string) {
  await get().sendMail({ from: config.mail.from || 'ASSET LITE <no-reply@localhost>', to, subject, text });
}
