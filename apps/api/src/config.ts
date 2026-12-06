import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

export const config = {
  port: Number(process.env.PORT || '3000'),
  host: process.env.HOST || '127.0.0.1',
  databaseUrl: process.env.DATABASE_URL || 'postgres://localhost:5432/rfidams',
  webOrigin: process.env.WEB_ORIGIN || 'http://localhost:5173',
  /** The address handhelds reach the API on; put in the enrolment QR. */
  handheldServerUrl: process.env.HANDHELD_SERVER_URL || process.env.WEB_ORIGIN || 'http://localhost:5173',
  jwtSecret:
    process.env.AUTH_JWT_SECRET ||
    'dev-rfidams-jwt-secret-change-in-production-32bytes',
  encryptionKey:
    process.env.AUTH_ENCRYPTION_KEY ||
    'dev-rfidams-mfa-aes256gcm-key-change-in-production',
  /** Outgoing mail. Nothing is sent until a host is given. */
  mail: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || '587'),
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    from: process.env.MAIL_FROM || '',
  },
  isProd: process.env.NODE_ENV === 'production',
  accessTokenTtlSeconds: 15 * 60, // 15 minutes (auto-refreshed transparently by client)
  standardSessionTtlHours: 8, // 8 hours when "Remember me" is unchecked
  rememberMeTtlDays: 365, // 365-day sliding session when "Remember me" is checked (until manual logout)
  refreshTokenTtlDays: 7,
  mfaChallengeTtlSeconds: 5 * 60, // 5 minutes
  maxFailedAttempts: 5,
  lockoutMinutes: 15,
  cookieNames: {
    access: 'rfid_access',
    refresh: 'rfid_refresh',
    mfaChallenge: 'rfid_mfa_challenge',
    mfaPending: 'rfid_mfa_pending',
  },
} as const;

if (config.isProd) {
  if (config.jwtSecret.startsWith('dev-') || config.jwtSecret.length < 32) {
    throw new Error('AUTH_JWT_SECRET must be a strong 32+ byte secret in production.');
  }
  if (config.encryptionKey.startsWith('dev-') || config.encryptionKey.length < 32) {
    throw new Error('AUTH_ENCRYPTION_KEY must be a strong 32+ byte secret in production.');
  }
}
