import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { cardStyle, h2Style, primaryBtn, secondaryBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { api, money, plural, shortDate, type AssetMaintenance } from '../operations/operationsApi';
import { subStyle, TableCard, useLoad } from '../operations/opsUi';
import type { AssetDetailResponse } from './assetsApi';

const APPLIES: Record<string, string> = { category: 'from its category', sub_category: 'from its sub-category', asset: 'set for this asset' };

/** Schedules, cover and past services of one asset, read from the same records as Operations. */
export function AssetMaintenanceTab({ asset, tick, onOpen }: { asset: AssetDetailResponse; tick: number; onOpen: (view: 'overview' | 'record') => void }) {
  const { data, error, reload } = useLoad(() => api<AssetMaintenance>(`/api/operations/maintenance/assets/${asset.id}`), asset.id, tick);
  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <CardSkeleton lines={5} />;

  const priced = data.history.filter((h) => h.cost !== null);
  const total = priced.reduce((sum, h) => sum + (h.cost ?? 0), 0);
  const share = priced.length && asset.cost ? Math.round((total / asset.cost) * 100) : null;
  const note = { margin: 0, fontSize: 13, color: '#4A5A78' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
        <section style={cardStyle} aria-label="Preventive schedule">
          <h2 style={h2Style}>Schedules</h2>
          {data.schedules.length === 0 && <p style={note}>No schedule applies to this asset.</p>}
          {data.schedules.map((s) => (
            <p key={s.id} style={note}>
              <strong style={{ color: '#9A3A06' }}>{s.label}</strong>
              <span style={subStyle}>Next due {shortDate(s.nextDue)} · {APPLIES[s.targetType]}</span>
            </p>
          ))}
          {data.visit && <p style={note}>Out for service since {shortDate(data.visit.sentOn)}{data.visit.vendor ? ` · ${data.visit.vendor}` : ''}.</p>}
          <button type="button" style={{ ...secondaryBtn, alignSelf: 'flex-start' }} onClick={() => onOpen('overview')}>{data.canManage ? 'Manage maintenance' : 'View details'}</button>
        </section>
        <section style={cardStyle} aria-label="Warranty and contracts">
          <h2 style={h2Style}>Warranty and contracts</h2>
          <p style={note}>Manufacturer warranty: {asset.warrantyEnd ? `${asset.warrantyStart ? `${shortDate(asset.warrantyStart.slice(0, 10))} to ` : 'until '}${shortDate(asset.warrantyEnd.slice(0, 10))}` : 'not recorded'}</p>
          <p style={note}>AMC: {asset.amcEnd ? `until ${shortDate(asset.amcEnd.slice(0, 10))}` : 'not covered'}</p>
        </section>
        {priced.length > 0 && (
          <section style={{ ...cardStyle, background: '#FEF1E9' }} aria-label="Service cost to date">
            <h2 style={h2Style}>Service cost to date</h2>
            <strong style={{ fontSize: 24 }}>{money(priced[0].currency, total)}</strong>
            <p style={note}>{plural(priced.length, 'service')} with a cost{share !== null ? ` · ${share}% of purchase cost` : ''}</p>
          </section>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={h2Style}>Service log</h2>
        {data.canManage && <button type="button" style={primaryBtn} onClick={() => onOpen('record')}>Record service</button>}
      </div>
      {data.history.length === 0 ? (
        <p style={note}>No service has been recorded.</p>
      ) : (
        <TableCard label="Service log">
          <thead>
            <tr>
              <th style={thStyle}>Date</th>
              <th style={thStyle}>Type</th>
              <th style={thStyle}>Done by</th>
              <th style={thStyle}>Notes</th>
              <th style={{ ...thStyle, textAlign: 'right' }}>Cost</th>
            </tr>
          </thead>
          <tbody>
            {data.history.map((h) => (
              <tr key={h.id}>
                <td style={tdStyle}>{shortDate(h.performedOn)}</td>
                <td style={tdStyle}>{h.kind}</td>
                <td style={tdStyle}>{h.vendor ?? 'Internal team'}</td>
                <td style={tdStyle}>{h.what ?? '—'}</td>
                <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">{money(h.currency, h.cost)}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
    </div>
  );
}
