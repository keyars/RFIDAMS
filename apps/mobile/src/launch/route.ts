/** Where the app opens, from what the handheld knows (MOBILE_APP.md section 5.5, M0). Pure so it can be tested. */
export type LaunchFacts = {
  unsafe: boolean;
  hasKey: boolean;
  deviceId: string | null;
  status: string | null;
  signedIn: boolean;
  pinMustChange: boolean;
  branchChosen: boolean;
  /** Offline for longer than the company limit. */
  offlineExpired?: boolean;
};

export function launchRoute(f: LaunchFacts): 'S-07' | 'S-02' | 'S-03' | 'S-04' | 'S-05' | 'S-06' | 'MAIN' {
  if (f.unsafe) return 'S-07';
  if (!f.deviceId || !f.hasKey) return 'S-02';
  if (f.status === 'disabled' || f.status === 'wiped') return 'S-07';
  if (f.status !== 'active') return 'S-03';
  if (f.offlineExpired) return 'S-07';
  if (!f.signedIn) return 'S-04';
  if (f.pinMustChange) return 'S-05';
  return f.branchChosen ? 'MAIN' : 'S-06';
}

/** S-05 rules, exactly as the design lists them. The company's own PIN rules are checked by the server on save. */
export const PIN_LENGTH = 6;
export function pinRules(pin: string) {
  const six = pin.length === PIN_LENGTH && /^\d+$/.test(pin);
  const same = six && new Set(pin).size === 1;
  const digits = pin.split('').map(Number);
  const up = six && digits.every((d, i) => i === 0 || d === digits[i - 1]! + 1);
  const down = six && digits.every((d, i) => i === 0 || d === digits[i - 1]! - 1);
  return { length: six, notSame: six && !same, notRun: six && !up && !down, ok: six && !same && !up && !down };
}
