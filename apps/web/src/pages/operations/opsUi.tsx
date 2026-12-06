import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cardStyle, h2Style } from '../audits/auditsUi';

export const ORANGE = '#EA580C';
export const ORANGE_TEXT = '#9A3A06';
export const ORANGE_TINT = '#FEF1E9';

const TONES: Record<string, [string, string]> = {
  neutral: ['#EEF1F6', '#3B4A63'],
  amber: ['#FFF4E0', '#8A4B00'],
  orange: ['#FFF0E6', '#9A3A06'],
  green: ['#E7F6EC', '#126B34'],
  red: ['#FDECEC', '#A61B1B'],
  blue: ['#E6F3FB', '#035C8F'],
};

const CHIP_TONE: Record<string, keyof typeof TONES> = {
  Requested: 'neutral', 'Waiting approval': 'amber', Approved: 'green', 'In transit': 'orange', Received: 'green', 'Partly received': 'red', Cancelled: 'neutral', Rejected: 'red',
  'Not received': 'red', Extra: 'amber', Damaged: 'amber', 'On the way': 'orange', 'Not sent': 'neutral', Waiting: 'neutral',
  'Checked out': 'blue', Overdue: 'red', 'Due soon': 'amber', Leaving: 'red', Returned: 'green', 'Still held': 'red',
  Planned: 'neutral', Done: 'green', 'Under maintenance': 'orange',
  'Waiting for Branch Manager': 'amber', 'Waiting for Finance': 'amber', Disposed: 'neutral',
};

export function Chip({ label }: { label: string }) {
  // Approval chains are configurable, so any "Waiting for <role>" is amber
  const [bg, fg] = TONES[CHIP_TONE[label] ?? (label.startsWith('Waiting for ') ? 'amber' : 'neutral')];
  return <span style={{ padding: '3px 8px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>{label}</span>;
}

export const subStyle: CSSProperties = { display: 'block', fontSize: 12, color: '#6B7A95' };
export const linkStyle: CSSProperties = { fontWeight: 700, color: '#1F5EFF', textDecoration: 'none' };
export const kpiGrid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 };

/** Main list on the left, side panel on the right; stacks on narrow screens. */
export function Split({ children, side }: { children: ReactNode; side: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
      <div style={{ flex: '999 1 602px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>{children}</div>
      <aside style={{ ...cardStyle, flex: '1 1 300px' }}>{side}</aside>
    </div>
  );
}

export function TableCard({ label, minWidth = 680, children }: { label: string; minWidth?: number; children: ReactNode }) {
  return (
    <section aria-label={label} style={{ background: '#FFFFFF', border: '1px solid #E3E8F0', borderRadius: 14, overflow: 'hidden', minWidth: 0 }}>
      <div style={{ overflowX: 'auto' }} tabIndex={0}>
        <table style={{ width: '100%', minWidth, borderCollapse: 'collapse', fontSize: 13 }}>{children}</table>
      </div>
    </section>
  );
}

export function SideNote({ title, text, tint = '#F7F9FC' }: { title: string; text: string; tint?: string }) {
  return (
    <div style={{ padding: 10, borderRadius: 10, background: tint, display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span style={{ fontSize: 13, fontWeight: 600 }}>{title}</span>
      <span style={{ fontSize: 12, color: '#4A5A78' }}>{text}</span>
    </div>
  );
}

export const SideTitle = ({ children }: { children: ReactNode }) => <h2 style={h2Style}>{children}</h2>;

/** Loads data for a view; clears stale rows when the key changes and refreshes quietly on `tick`. */
export function useLoad<T>(load: () => Promise<T>, key: string, tick: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const lastKey = useRef('');
  const loadRef = useRef(load);
  loadRef.current = load;

  const run = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await loadRef.current();
      if (mine === seq.current) {
        setData(next);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (lastKey.current !== key) {
      lastKey.current = key;
      setData(null);
    }
    void run();
  }, [key, tick, run]);

  return { data, error, reload: run };
}

/** One submit at a time, with the server message shown inside the window. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const reset = useCallback(() => setBusy(false), []);
  return { busy, error, run, reset };
}
