import React from 'react';

interface AuthSplitLayoutProps {
  rightAriaLabel: string;
  cardMaxWidth?: number;
  cardPadding?: number;
  cardGap?: number;
  belowCard?: React.ReactNode;
  children: React.ReactNode;
}

export function AuthSplitLayout({
  rightAriaLabel,
  cardMaxWidth = 420,
  cardPadding = 36,
  cardGap = 22,
  belowCard,
  children,
}: AuthSplitLayoutProps) {
  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexWrap: 'wrap',
        fontFamily: 'var(--font-body)',
        color: 'var(--c-text)',
        background: 'var(--c-card)',
      }}
    >
      <section
        aria-label="About the system"
        style={{
          flex: '1 1 420px',
          background: 'var(--c-navy)',
          color: 'var(--c-sidebar-text)',
          padding: 48,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 40,
          minHeight: 360,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span
              aria-hidden="true"
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: 'linear-gradient(135deg, #00A3AD 0%, #006A71 100%)',
                color: '#FFFFFF',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: 'var(--font-heading)',
                fontWeight: 800,
                fontSize: 16,
              }}
            >
              AL
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
              <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 800, fontSize: 21, color: '#FFFFFF', letterSpacing: '0.02em' }}>
                ASSET LITE
              </span>
              <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--c-sidebar-label)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                Universal Asset Management System
              </span>
            </div>
          </div>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--c-sidebar-label)',
            }}
          >
            Multi-Industry · Manual, QR &amp; RFID Ready
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 28,
            maxWidth: 460,
          }}
        >
          <svg width="220" height="120" viewBox="0 0 220 120" aria-hidden="true">
            <circle cx="60" cy="60" r="18" fill="#006A71" />
            <path
              d="M60 52v16M54 60h12"
              stroke="#FFFFFF"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <path
              d="M92 36a34 34 0 0 1 0 48M106 24a52 52 0 0 1 0 72M120 12a70 70 0 0 1 0 96"
              fill="none"
              stroke="#0E8C94"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <rect x="150" y="30" width="24" height="16" rx="4" fill="#0284C7" />
            <rect x="180" y="52" width="24" height="16" rx="4" fill="#16A34A" />
            <rect x="156" y="74" width="24" height="16" rx="4" fill="#7C3AED" />
            <rect x="186" y="94" width="24" height="16" rx="4" fill="#EA580C" />
          </svg>
          <h1
            style={{
              margin: 0,
              fontFamily: 'var(--font-heading)',
              fontSize: 34,
              lineHeight: 1.15,
              fontWeight: 800,
              letterSpacing: '-0.02em',
              color: '#FFFFFF',
            }}
          >
            Every asset, every location, one register.
          </h1>
          <ul
            style={{
              margin: 0,
              padding: 0,
              listStyle: 'none',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              fontSize: 15,
            }}
          >
            {[
              { color: 'var(--c-success)', text: 'Live audit progress from every handheld' },
              { color: 'var(--m-tags)', text: 'Tag printing in bulk, ready for your printers' },
              { color: 'var(--c-danger)', text: 'Missing assets tracked until they are found' },
            ].map((item) => (
              <li
                key={item.text}
                style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}
              >
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: 7,
                    background: item.color,
                    flex: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="3"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M5 12l5 5 9-10" />
                  </svg>
                </span>
                <span>{item.text}</span>
              </li>
            ))}
          </ul>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 13,
            color: 'var(--c-sidebar-label)',
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#7BA6AA"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z" />
          </svg>
          <span>Protected by two-step verification · all activity is logged</span>
        </div>
      </section>

      <main
        aria-label={rightAriaLabel}
        style={{
          flex: '1 1 420px',
          position: 'relative',
          padding: '40px 32px 28px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 24,
          background: 'var(--c-surface)',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: cardMaxWidth,
            margin: 'auto 0',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div
            style={{
              width: '100%',
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-window)',
              padding: cardPadding,
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: cardGap,
            }}
          >
            {children}
          </div>
          {belowCard && <div style={{ width: '100%' }}>{belowCard}</div>}
        </div>

        <footer
          style={{
            width: '100%',
            maxWidth: cardMaxWidth,
            paddingTop: 16,
            borderTop: '1px solid var(--c-border)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-text-2)' }}>
            ASSET LITE · A Product of O Clock Software Pvt Ltd
          </span>
          <span style={{ fontSize: 11, color: 'var(--c-text-faint)', textAlign: 'center' }}>
            © {new Date().getFullYear()} O Clock Software Pvt Ltd. All rights reserved.
          </span>
        </footer>
      </main>
    </div>
  );
}
