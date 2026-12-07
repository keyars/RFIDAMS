import { useCallback, useEffect, useRef, useState } from 'react';
import { openDb } from '../data/db/open';
import { AuditSession } from './audit';

/** Opens a saved audit for a screen. `version` changes whenever something in it does, so lists and numbers redraw. */
export function useAudit(id: string | null | undefined) {
  const [session, setSession] = useState<AuditSession | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(null);
    (async () => {
      try {
        if (!id) { if (!cancelled) { setSession(null); setLoading(false); } return; }
        const s = await AuditSession.resume(await openDb(), id);
        if (cancelled) return;
        setSession(s); setError(s ? null : 'This audit is no longer on this handheld.'); setLoading(false);
      } catch (e) { if (!cancelled) { setError(e instanceof Error ? e.message : 'Could not open this audit.'); setLoading(false); } }
    })();
    return () => { cancelled = true; };
  }, [id]);
  const bump = useCallback(() => { if (alive.current) setVersion((v) => v + 1); }, []);
  /** Reads the audit again from what is saved (for example after an upload finished in the background). */
  const reload = useCallback(async () => {
    if (!id) return;
    try { const s = await AuditSession.resume(await openDb(), id); if (alive.current && s) { setSession(s); setVersion((v) => v + 1); } } catch { /* keep showing what we have */ }
  }, [id]);
  return { session, version, bump, reload, error, loading };
}
