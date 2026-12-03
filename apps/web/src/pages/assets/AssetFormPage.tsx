import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useActivity } from '../../context/ActivityContext';
import { AppShell } from '../../components/shell/AppShell';
import { UiIcon } from '../../components/icons/Icons';

const SECTIONS = [
  { id: 'basic', name: 'Basic details', mark: '✓', dot: '#16A34A', bg: 'transparent', fg: '#33415C' },
  { id: 'location', name: 'Location and custody', mark: '✓', dot: '#16A34A', bg: 'transparent', fg: '#33415C' },
  { id: 'finance', name: 'Purchase and finance', mark: '3', dot: '#0284C7', bg: '#EAF5FC', fg: '#035C8F' },
  { id: 'custom', name: 'IT equipment fields', mark: '!', dot: '#DC2626', bg: 'transparent', fg: '#33415C' },
  { id: 'files', name: 'Photos and documents', mark: '5', dot: '#B4BED0', bg: 'transparent', fg: '#33415C' },
];

export function AssetFormPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { recordActivity } = useActivity();
  const isEdit = Boolean(id);

  const [assetName, setAssetName] = useState('Dell Latitude 7450');
  const [ramGb, setRamGb] = useState('');
  const [quantity, setQuantity] = useState(1);

  const ramInvalid = ramGb.trim() === '' || Number.isNaN(Number(ramGb));

  function handleSave(addAnother = false) {
    recordActivity({
      who: 'Company Admin',
      module: 'assets',
      summary: isEdit
        ? `Updated asset ${id} (${assetName})`
        : `Created ${quantity} asset(s): ${assetName}`,
      from: '127.0.0.1',
    });
    if (addAnother) {
      setAssetName('');
      setRamGb('');
      return;
    }
    navigate(`/assets/${id ?? 'AST-000448'}/overview`);
  }

  return (
    <AppShell activeModule="assets">
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span
            style={{
              width: 44,
              height: 44,
              borderRadius: 'var(--r-lg)',
              background: 'var(--m-assets)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <UiIcon name="plus" size={24} color="#FFFFFF" />
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <nav
              aria-label="Breadcrumb"
              style={{ display: 'flex', gap: 5, fontSize: 12, color: 'var(--c-text-muted)' }}
            >
              <Link to="/assets">Assets</Link>
              <span aria-hidden="true">/</span>
              <span>{isEdit ? `Edit ${id}` : 'New asset'}</span>
            </nav>
            <h1 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 800 }}>
              {isEdit ? `Edit asset ${id}` : 'Add asset'}
            </h1>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <Link
            to="/assets"
            style={{
              height: 40,
              padding: '0 14px',
              border: '1px solid var(--c-border-input)',
              borderRadius: 'var(--r-md)',
              background: 'var(--c-card)',
              font: '600 14px var(--font-body)',
              color: 'var(--c-text)',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            Cancel
          </Link>
          <button
            type="button"
            onClick={() => handleSave(true)}
            style={{
              height: 40,
              padding: '0 14px',
              border: '1px solid var(--c-border-input)',
              borderRadius: 'var(--r-md)',
              background: 'var(--c-card)',
              font: '600 14px var(--font-body)',
              color: 'var(--c-text)',
            }}
          >
            Save and add another
          </button>
          <button
            type="button"
            onClick={() => handleSave(false)}
            style={{
              height: 40,
              padding: '0 16px',
              border: 0,
              borderRadius: 'var(--r-md)',
              background: 'var(--c-primary)',
              font: '600 14px var(--font-body)',
              color: '#FFFFFF',
            }}
          >
            Save asset
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <nav
          aria-label="Form sections"
          style={{
            flex: '1 1 200px',
            maxWidth: 230,
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {SECTIONS.map((sc) => (
            <a
              key={sc.id}
              href={`#${sc.id}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '9px 10px',
                borderRadius: 'var(--r-btn-sm)',
                background: sc.bg,
                color: sc.fg,
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: '50%',
                  background: sc.dot,
                  color: '#FFFFFF',
                  fontSize: 11,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {sc.mark}
              </span>
              {sc.name}
            </a>
          ))}
        </nav>

        <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section
            id="basic"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Basic details</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>Asset name <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                <input
                  type="text"
                  value={assetName}
                  onChange={(e) => setAssetName(e.target.value)}
                  style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)' }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Asset code
                <input
                  type="text"
                  disabled={isEdit}
                  defaultValue={isEdit ? id : ''}
                  placeholder="Leave blank to generate"
                  style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)' }}
                />
                <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--c-text-faint)' }}>Pattern AST-###### · next AST-000448</span>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>Category <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>IT equipment</option>
                  <option>Furniture</option>
                  <option>Machinery</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Sub-category
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>Laptops</option>
                  <option>Monitors</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Manufacturer
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>Dell</option>
                  <option>Lenovo</option>
                  <option>HP</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Model
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>Latitude 7450</option>
                  <option>Latitude 5440</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Serial number
                <input type="text" placeholder="As printed on the asset" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Condition
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>New</option>
                  <option>Good</option>
                </select>
              </label>
            </div>
          </section>

          <section
            id="location"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Location and custody</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>Location <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                <button type="button" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)', font: '400 14px var(--font-body)', color: 'var(--c-text)', textAlign: 'left' }}>
                  Dubai HQ › Tower A › Floor 3 › IT Store ▾
                </button>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Custodian
                <input type="text" placeholder="Search employee or department" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Status
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>In store</option>
                  <option>In use</option>
                </select>
              </label>
            </div>
          </section>

          <section
            id="finance"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Purchase and finance</h2>
              <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>Visible to finance roles</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Vendor
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>Gulf IT Supplies LLC</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                PO number
                <input type="text" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Purchase date
                <input type="date" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Cost (AED)
                <input type="text" inputMode="decimal" placeholder="0.00" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', textAlign: 'right' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                GL account
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>1520 · IT Hardware (category default)</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Warranty until
                <input type="date" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)' }} />
              </label>
            </div>
          </section>

          <section
            id="custom"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>IT equipment fields</h2>
              <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>From the category in Masters</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Processor
                <input type="text" style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>RAM (GB) <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={ramGb}
                  onChange={(e) => setRamGb(e.target.value)}
                  aria-invalid={ramInvalid}
                  aria-describedby={ramInvalid ? 'ram-err' : undefined}
                  style={{
                    height: 40,
                    padding: '0 12px',
                    border: `1px solid ${ramInvalid ? 'var(--c-danger)' : 'var(--c-border-input)'}`,
                    borderRadius: 'var(--r-md)',
                    font: '400 14px var(--font-body)',
                  }}
                />
                {ramInvalid && (
                  <span id="ram-err" style={{ fontWeight: 500, fontSize: 12, color: 'var(--c-danger-fg)' }}>
                    Enter a number, e.g. 16
                  </span>
                )}
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>Operating system <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span></span>
                <select style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)', color: 'var(--c-text)', background: 'var(--c-card)' }}>
                  <option>Windows 11 Pro</option>
                  <option>macOS</option>
                  <option>Ubuntu LTS</option>
                </select>
              </label>
            </div>
          </section>

          <section
            id="files"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Photos and documents</h2>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap', padding: 22, border: '2px dashed #C6D3E4', borderRadius: 'var(--r-lg)', background: '#F9FBFD', fontSize: 13, color: 'var(--c-text-muted)' }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0284C7" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M12 16V4M7 9l5-5 5 5M4 20h16" />
              </svg>
              <span>
                Drop files or{' '}
                <button type="button" style={{ border: 0, background: 'transparent', padding: 0, font: '600 13px var(--font-body)', color: 'var(--c-primary)' }}>
                  browse
                </button>{' '}
                · JPG, PNG, WebP up to 10 MB · PDF up to 20 MB
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
              Files are checked for malware before they can be opened; photo location data is removed.
            </p>
          </section>
        </div>

        <aside style={{ flex: '1 1 280px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Create several at once</h2>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
              For identical items such as 200 chairs. Each gets its own code; serial numbers stay blank.
            </p>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              How many
              <input
                type="number"
                min={1}
                max={5000}
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
                style={{ height: 40, padding: '0 12px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', font: '400 14px var(--font-body)' }}
              />
            </label>
          </section>

          <section style={{ background: 'var(--m-assets-tint)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700, color: 'var(--m-assets-text)' }}>
              After saving
            </h2>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--c-text)', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <li>Tag state starts as Not tagged</li>
              <li>Download its ZPL tag, or queue it for tagging on a handheld</li>
              <li>The asset appears in the next audit of its location</li>
            </ul>
          </section>
        </aside>
      </div>
    </AppShell>
  );
}
