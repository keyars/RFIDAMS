import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

interface Company { name: string; colour: string; note: string }
interface Loc { kind: 'location'; code: string; name: string; type: string; branch: string; path: string[]; active: boolean; assetCount: number }
interface Asset {
  kind: 'asset'; code: string; name: string; description: string | null; category: string; manufacturer: string | null; model: string | null; status: string; condition: string | null;
  tagged: boolean; branch: string; location: string; path: string[]; lastAuditedAt: string | null; warrantyEnd: string | null; active: boolean;
}
type State = { s: 'loading' } | { s: 'gone' } | { s: 'busy' } | { s: 'ok'; company: Company; profile: Loc | Asset };

const words = (v: string) => v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : null);

/** Read-only page opened from the QR or link on a label. No sign-in and no app frame. */
export function PublicProfilePage() {
  const { company = '', kind = '', code = '' } = useParams();
  const [state, setState] = useState<State>({ s: 'loading' });
  useEffect(() => {
    let live = true;
    setState({ s: 'loading' });
    fetch(`/api/public/${encodeURIComponent(company)}/${encodeURIComponent(kind)}/${encodeURIComponent(code)}`)
      .then(async (r) => {
        if (!live) return;
        if (r.status === 429) return setState({ s: 'busy' });
        if (!r.ok) return setState({ s: 'gone' });
        const j = await r.json();
        setState({ s: 'ok', company: j.company, profile: j.profile });
      })
      .catch(() => live && setState({ s: 'gone' }));
    return () => { live = false; };
  }, [company, kind, code]);

  useEffect(() => { document.title = state.s === 'ok' ? `${state.profile.name} · ${state.company.name}` : 'Profile'; }, [state]);

  const accent = state.s === 'ok' ? state.company.colour : '#1F5EFF';
  const rows: Array<[string, string | null]> = [];
  if (state.s === 'ok') {
    const p = state.profile;
    if (p.kind === 'asset') {
      rows.push(['Asset code', p.code], ['Category', p.category], ['Make and model', [p.manufacturer, p.model].filter(Boolean).join(' ') || null], ['Condition', p.condition ? words(p.condition) : null],
        ['Branch', p.branch], ['Place', p.path.join(' › ')], ['Last checked', day(p.lastAuditedAt)], ['Warranty ends', day(p.warrantyEnd)], ['RFID tag', p.tagged ? 'Fitted' : 'Not fitted yet']);
    } else {
      rows.push(['Location code', p.code], ['Type', words(p.type)], ['Branch', p.branch], ['Place', p.path.join(' › ')], ['Assets inside', String(p.assetCount)]);
    }
  }

  return (
    <main style={{ minHeight: '100vh', background: '#F3F5F9', fontFamily: 'Inter, system-ui, sans-serif', color: '#0B1B3F', display: 'flex', justifyContent: 'center', padding: '24px 16px' }}>
      <div style={{ width: '100%', maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, fontWeight: 700 }}>
          <span aria-hidden style={{ width: 10, height: 28, borderRadius: 5, background: accent }} />
          {state.s === 'ok' ? state.company.name : 'Asset profile'}
        </header>
        {state.s === 'loading' && <p role="status" style={{ color: '#4A5A78' }}>Loading…</p>}
        {state.s === 'busy' && <section style={card}><h1 style={h1}>Please wait a moment</h1><p style={muted}>Too many pages were opened from this address. Try again in a minute.</p></section>}
        {state.s === 'gone' && <section style={card}><h1 style={h1}>This page is not available</h1><p style={muted}>The label may be old, the item may have been removed, or the company has switched public pages off.</p></section>}
        {state.s === 'ok' && (
          <>
            <section style={card} aria-label="Profile">
              <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: accent }}>{state.profile.kind === 'asset' ? 'Asset' : 'Location'}</span>
              <h1 style={h1}>{state.profile.name}</h1>
              {state.profile.kind === 'asset' && (
                <span data-testid="public-status" style={{ alignSelf: 'flex-start', padding: '4px 10px', borderRadius: 999, fontSize: 13, fontWeight: 700, background: '#EEF1F6' }}>
                  {state.profile.active ? words(state.profile.status) : 'Removed from the register'}
                </span>
              )}
              {state.profile.kind === 'location' && !state.profile.active && <span style={{ alignSelf: 'flex-start', padding: '4px 10px', borderRadius: 999, fontSize: 13, fontWeight: 700, background: '#EEF1F6' }}>Not in use</span>}
              {state.profile.kind === 'asset' && state.profile.description && <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: '#33415C' }}>{state.profile.description}</p>}
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'minmax(96px, 36%) 1fr', gap: '10px 12px', fontSize: 14 }}>
                {rows.filter(([, v]) => v).map(([k, v]) => (
                  <div key={k} style={{ display: 'contents' }}>
                    <dt style={{ color: '#6B7A95' }}>{k}</dt>
                    <dd style={{ margin: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
            {state.company.note && <section style={{ ...card, background: '#FFF8E6', borderColor: '#F3D98B' }} aria-label="Note"><p style={{ margin: 0, fontSize: 14, lineHeight: 1.5 }}>{state.company.note}</p></section>}
            <p style={{ ...muted, fontSize: 13 }}>Staff: <Link to={state.profile.kind === 'asset' ? `/assets?q=${encodeURIComponent(state.profile.code)}` : `/locations/${encodeURIComponent(state.profile.code)}`} style={{ color: accent, fontWeight: 600 }}>sign in to open the full record</Link>.</p>
          </>
        )}
      </div>
    </main>
  );
}

const card: React.CSSProperties = { background: '#FFFFFF', border: '1px solid #E3E8F0', borderRadius: 16, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 };
const h1: React.CSSProperties = { margin: 0, fontSize: 24, lineHeight: 1.2, fontFamily: 'var(--font-heading, Inter, sans-serif)' };
const muted: React.CSSProperties = { margin: 0, color: '#4A5A78', fontSize: 14, lineHeight: 1.5 };
