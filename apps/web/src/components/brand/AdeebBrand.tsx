import adeebMarkTeal from '../../assets/branding/adeeb-mark-teal.png';
import adeebMarkWhite from '../../assets/branding/adeeb-mark-white.png';
import coreninePartner from '../../assets/branding/corenine-partner.png';
import coreninePartnerWhite from '../../assets/branding/corenine-partner-white.png';

export interface AdeebBrandLockupProps {
  variant: 'dark' | 'light';
  compact?: boolean;
  size?: 'sm' | 'md';
}

export function AdeebBrandLockup({
  variant,
  compact = false,
  size = 'sm',
}: AdeebBrandLockupProps) {
  const isDark = variant === 'dark';
  const markSrc = isDark ? adeebMarkWhite : adeebMarkTeal;

  if (compact) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 36,
          height: 36,
          flexShrink: 0,
        }}
      >
        <img
          src={markSrc}
          alt="Adeeb Group"
          style={{
            width: 32,
            height: 32,
            objectFit: 'contain',
            display: 'block',
          }}
        />
      </div>
    );
  }

  const markHeight = size === 'md' ? 40 : 32;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: size === 'md' ? 12 : 9,
        minWidth: 0,
      }}
    >
      <img
        src={markSrc}
        alt="Adeeb Group"
        style={{
          height: markHeight,
          width: 'auto',
          objectFit: 'contain',
          flexShrink: 0,
          display: 'block',
        }}
      />
      <span
        aria-hidden="true"
        style={{
          width: 1,
          height: size === 'md' ? 36 : 30,
          background: isDark
            ? 'rgba(255, 255, 255, 0.24)'
            : 'rgba(0, 106, 113, 0.24)',
          flexShrink: 0,
        }}
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          lineHeight: 1.15,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--font-heading)',
            fontWeight: 800,
            fontSize: size === 'md' ? 18 : 15,
            letterSpacing: '-0.015em',
            color: isDark ? '#FFFFFF' : '#006A71',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          Adeeb Group
        </span>
        <span
          style={{
            marginTop: 2,
            fontSize: size === 'md' ? 11 : 9.5,
            fontWeight: 500,
            lineHeight: 1.25,
            color: isDark ? 'rgba(203, 227, 229, 0.85)' : '#4A5A78',
          }}
        >
          (Member of Sultan Bin Rashed Group)
        </span>
      </div>
    </div>
  );
}

export interface CoreNinePartnerProps {
  variant: 'dark' | 'light';
  compact?: boolean;
  layout?: 'stacked' | 'inline';
  height?: number;
}

export function CoreNinePartner({
  variant,
  compact = false,
  layout = 'stacked',
  height,
}: CoreNinePartnerProps) {
  const isDark = variant === 'dark';
  const logoSrc = isDark ? coreninePartnerWhite : coreninePartner;

  if (compact) {
    return (
      <div
        title="Technology Partner: CoreNine Infinity Technology LLC"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
        }}
      >
        <img
          src={logoSrc}
          alt="CoreNine Infinity Technology LLC"
          style={{
            width: 44,
            height: 'auto',
            maxHeight: 18,
            objectFit: 'contain',
            display: 'block',
          }}
        />
      </div>
    );
  }

  const isInline = layout === 'inline';
  const imgHeight = height ?? (isInline ? 20 : 26);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: isInline ? 'row' : 'column',
        alignItems: isInline ? 'center' : 'flex-start',
        gap: isInline ? 10 : 6,
        minWidth: 0,
      }}
    >
      <span
        style={{
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: isDark ? 'var(--c-sidebar-label)' : 'var(--c-text-faint)',
          whiteSpace: 'nowrap',
          lineHeight: 1,
        }}
      >
        Technology Partner
      </span>
      <img
        src={logoSrc}
        alt="CoreNine Infinity Technology LLC"
        style={{
          height: imgHeight,
          width: 'auto',
          maxWidth: '100%',
          objectFit: 'contain',
          display: 'block',
        }}
      />
    </div>
  );
}
