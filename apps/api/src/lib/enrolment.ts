import { randomInt } from 'node:crypto';

/** One-time enrolment codes: six characters without look-alikes, shown as K7Q-49M. Only a hash is stored. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ENROL_CODE_MINUTES = 15;

export function newEnrolCode(): string {
  const raw = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${raw.slice(0, 3)}-${raw.slice(3)}`;
}

export const normalizeEnrolCode = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
