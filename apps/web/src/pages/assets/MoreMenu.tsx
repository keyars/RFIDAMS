import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/primitives/Button';

/** "More ▾" on a record: a small menu that closes on Escape or a click outside. */
export function MoreMenu({ items }: { items: Array<{ label: string; danger?: boolean; onSelect: () => void }> }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  if (items.length === 0) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const all = [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
    }
  };

  return (
    <div ref={root} style={{ position: 'relative' }} onKeyDown={onKeyDown}>
      <Button variant="secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        More ▾
      </Button>
      {open && (
        <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 210, padding: 6, background: '#FFFFFF', border: '1px solid #E3E8F0', borderRadius: 12, boxShadow: '0 10px 30px rgba(11, 27, 63, 0.14)', display: 'flex', flexDirection: 'column' }}>
          {items.map((i) => (
            <button
              key={i.label}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                i.onSelect();
              }}
              style={{ border: 0, background: 'transparent', textAlign: 'left', padding: '10px 10px', borderRadius: 8, font: '500 14px Inter, sans-serif', color: i.danger ? '#A61B1B' : '#0B1B3F', cursor: 'pointer' }}
            >
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
