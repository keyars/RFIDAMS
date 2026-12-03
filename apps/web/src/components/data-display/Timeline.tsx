export interface TimelineEvent {
  id: string;
  color: string;
  title: string;
  meta: string;
}

export function Timeline({ events }: { events: TimelineEvent[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {events.map((ev) => (
        <div key={ev.id} style={{ display: 'flex', gap: 10 }}>
          <span
            style={{
              width: 8,
              height: 8,
              marginTop: 6,
              borderRadius: '50%',
              background: ev.color,
              flex: 'none',
            }}
            aria-hidden="true"
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--c-text)' }}>
              {ev.title}
            </span>
            <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
              {ev.meta}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
