import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Button } from '../../components/primitives/Button';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { ASSET_CONDITION_OPTIONS, type AssetDetailResponse, type AssetsLookupsResponse } from './assetsApi';

const inputStyle: React.CSSProperties = {
  height: 40,
  padding: '0 12px',
  border: '1px solid var(--c-border-input)',
  borderRadius: 'var(--r-md)',
  fontSize: 14,
  color: 'var(--c-text)',
  background: 'var(--c-card)',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  fontSize: 13,
  fontWeight: 600,
  color: 'var(--c-text)',
};

// Statuses owned by another flow: shown, but never changed from this form
const MANAGED_STATUS: Record<string, [string, string]> = {
  missing: ['Missing', 'Cleared by a handheld read or from the Missing page.'],
  checked_out: ['Checked out', 'Cleared when the asset is checked in.'],
  in_transit: ['In transit', 'Cleared when the transfer is scanned in.'],
  under_repair: ['Under maintenance', 'Cleared from Operations › Maintenance.'],
  disposed: ['Disposed', 'Set by an approved disposal or write-off.'],
};

export function AssetFormPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const isEdit = Boolean(id);
  const canViewFinancial = hasPermission('view_financial');

  const [lookups, setLookups] = useState<AssetsLookupsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [version, setVersion] = useState<number | undefined>(undefined);

  // Form fields
  const [assetCode, setAssetCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [subCategoryId, setSubCategoryId] = useState('');
  const [manufacturerId, setManufacturerId] = useState('');
  const [modelId, setModelId] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [branchId, setBranchId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [custodianEmployeeId, setCustodianEmployeeId] = useState('');
  const [status, setStatus] = useState('in_use');
  const [condition, setCondition] = useState('Good');
  const [vendorId, setVendorId] = useState('');
  const [poNumber, setPoNumber] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [purchaseDate, setPurchaseDate] = useState('');
  const [cost, setCost] = useState('');
  const [currency, setCurrency] = useState('AED');
  const [glAccountId, setGlAccountId] = useState('');
  const [costCentreId, setCostCentreId] = useState('');
  const [depreciationMethod, setDepreciationMethod] = useState<'straight_line' | 'declining_balance' | 'none'>('straight_line');
  const [usefulLifeMonths, setUsefulLifeMonths] = useState('36');
  const [salvageValue, setSalvageValue] = useState('');
  const [warrantyStart, setWarrantyStart] = useState('');
  const [warrantyEnd, setWarrantyEnd] = useState('');
  const [amcEnd, setAmcEnd] = useState('');
  const [quantityInput, setQuantityInput] = useState('1');
  const quantity = Math.min(50, Math.max(1, parseInt(quantityInput, 10) || 1));

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const lkRes = await apiFetch('/api/assets/lookups');
        if (!lkRes.ok) throw new Error('Could not load master lookups.');
        const lk = (await lkRes.json()) as AssetsLookupsResponse;
        if (!active) return;
        setLookups(lk);

        if (isEdit && id) {
          const detRes = await apiFetch(`/api/assets/${encodeURIComponent(id)}`);
          if (!detRes.ok) throw new Error('Asset not found or outside your branch scope.');
          const det = (await detRes.json()) as AssetDetailResponse;
          if (!active) return;

          setAssetCode(det.assetCode);
          setName(det.name);
          setDescription(det.description ?? '');
          setCategoryId(det.categoryId);
          setSubCategoryId(det.subCategoryId ?? '');
          setManufacturerId(det.manufacturerId ?? '');
          setModelId(det.modelId ?? '');
          setSerialNumber(det.serialNumber ?? '');
          setBranchId(det.branchId);
          setLocationId(det.locationId);
          setCustodianEmployeeId(det.custodianEmployeeId ?? '');
          setStatus(det.status);
          setCondition(det.condition ?? '');
          setVendorId(det.vendorId ?? '');
          setPoNumber(det.poNumber ?? '');
          setInvoiceNumber(det.invoiceNumber ?? '');
          setPurchaseDate(det.purchaseDate ?? '');
          setCost(det.cost !== null ? String(det.cost) : '');
          setCurrency(det.currency ?? 'AED');
          setGlAccountId(det.glAccountId ?? '');
          setCostCentreId(det.costCentreId ?? '');
          setDepreciationMethod(
            (det.depreciationMethod as 'straight_line' | 'declining_balance' | 'none') || 'straight_line',
          );
          setUsefulLifeMonths(det.usefulLifeMonths ? String(det.usefulLifeMonths) : '');
          setSalvageValue(det.salvageValue !== null ? String(det.salvageValue) : '');
          setWarrantyStart(det.warrantyStart ?? '');
          setWarrantyEnd(det.warrantyEnd ?? '');
          setAmcEnd(det.amcEnd ?? '');
          setVersion(det.version);
        } else {
          if (lk.baseCurrency) setCurrency(lk.baseCurrency);
          // Defaults from live lookups for fast creation
          const firstBranch = lk.branches[0];
          if (firstBranch) {
            setBranchId(firstBranch.id);
            const firstLoc = lk.locations.find((l) => l.branchId === firstBranch.id);
            if (firstLoc) setLocationId(firstLoc.id);
          }
          const firstCat = lk.categories[0];
          if (firstCat) {
            setCategoryId(firstCat.id);
            if (firstCat.defaultGlAccountId) setGlAccountId(firstCat.defaultGlAccountId);
            if (firstCat.defaultUsefulLifeMonths) setUsefulLifeMonths(String(firstCat.defaultUsefulLifeMonths));
          }
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) return;
        if (active) setError((err as Error).message);
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [id, isEdit]);

  const branchLocations = useMemo(
    () => (lookups?.locations ?? []).filter((l) => l.branchId === branchId),
    [lookups, branchId],
  );

  const catSubCategories = useMemo(
    () => (lookups?.subCategories ?? []).filter((s) => s.categoryId === categoryId),
    [lookups, categoryId],
  );

  const mfgModels = useMemo(
    () =>
      (lookups?.models ?? []).filter(
        (m) => !manufacturerId || m.manufacturerId === manufacturerId,
      ),
    [lookups, manufacturerId],
  );

  function handleBranchChange(nextBranchId: string) {
    setBranchId(nextBranchId);
    const firstLoc = (lookups?.locations ?? []).find((l) => l.branchId === nextBranchId);
    setLocationId(firstLoc?.id ?? '');
  }

  function handleCategoryChange(nextCategoryId: string) {
    setCategoryId(nextCategoryId);
    setSubCategoryId('');
    const cat = lookups?.categories.find((c) => c.id === nextCategoryId);
    if (!isEdit && cat) {
      if (cat.defaultGlAccountId) setGlAccountId(cat.defaultGlAccountId);
      if (cat.defaultUsefulLifeMonths) setUsefulLifeMonths(String(cat.defaultUsefulLifeMonths));
    }
  }

  async function handleSave(addAnother = false) {
    if (saving) return;
    setError(null);
    setToast(null);
    if (!name.trim()) {
      setError('Asset name is required.');
      return;
    }
    if (!categoryId || !branchId || !locationId) {
      setError('Category, Branch, and Location are required.');
      return;
    }
    if (canViewFinancial && cost !== '' && Number(cost) < 0) {
      setError('Purchase cost cannot be negative.');
      return;
    }
    if (canViewFinancial && salvageValue !== '' && Number(salvageValue) < 0) {
      setError('Salvage value cannot be negative.');
      return;
    }
    if (canViewFinancial && usefulLifeMonths !== '' && Number(usefulLifeMonths) < 1) {
      setError('Useful life must be at least 1 month.');
      return;
    }
    if (warrantyStart && warrantyEnd && warrantyEnd < warrantyStart) {
      setError('Warranty end date cannot be earlier than warranty start date.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        assetCode: assetCode.trim() || undefined,
        name: name.trim(),
        description: description.trim() || null,
        categoryId,
        subCategoryId: subCategoryId || null,
        manufacturerId: manufacturerId || null,
        modelId: modelId || null,
        serialNumber: serialNumber.trim() || null,
        branchId,
        locationId,
        custodianEmployeeId: custodianEmployeeId || null,
        status,
        condition: condition.trim() || null,
        vendorId: vendorId || null,
        poNumber: poNumber.trim() || null,
        invoiceNumber: invoiceNumber.trim() || null,
        purchaseDate: purchaseDate || null,
        cost: canViewFinancial && cost !== '' ? Number(cost) : undefined,
        currency: canViewFinancial ? currency : undefined,
        glAccountId: canViewFinancial ? glAccountId || null : undefined,
        costCentreId: costCentreId || null,
        depreciationMethod: canViewFinancial ? depreciationMethod : undefined,
        usefulLifeMonths: canViewFinancial ? (usefulLifeMonths ? Number(usefulLifeMonths) : null) : undefined,
        salvageValue: canViewFinancial && salvageValue !== '' ? Number(salvageValue) : undefined,
        warrantyStart: warrantyStart || null,
        warrantyEnd: warrantyEnd || null,
        amcEnd: amcEnd || null,
        ...(isEdit ? { version } : { quantity }),
      };

      const res = await apiFetch(isEdit ? `/api/assets/${encodeURIComponent(id!)}` : '/api/assets', {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to save asset.');
      }

      const body = (await res.json()) as {
        asset: { id: string; assetCode: string; name: string };
        count?: number;
      };

      if (!isEdit && addAnother) {
        const createdCount = body.count ?? 1;
        setToast(
          createdCount > 1
            ? `Saved ${createdCount} assets starting at ${body.asset.assetCode} (${body.asset.name}). Ready for next asset.`
            : `Saved ${body.asset.assetCode} (${body.asset.name}). Ready for next asset.`,
        );
        setAssetCode('');
        setName('');
        setSerialNumber('');
        setDescription('');
        setQuantityInput('1');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      navigate(`/assets/${body.asset.id}`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell activeModule="assets">
      <PageHeader
        module="assets"
        breadcrumbs={[
          { label: 'Assets', to: '/assets' },
          { label: isEdit ? `Edit ${assetCode || id}` : 'Add asset' },
        ]}
        title={isEdit ? `Edit asset ${assetCode || ''}` : 'Add asset'}
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button to={isEdit && id ? `/assets/${id}` : '/assets'} variant="secondary">
              Cancel
            </Button>
            {!isEdit && (
              <Button variant="secondary" disabled={saving || loading} onClick={() => void handleSave(true)}>
                Save and add another
              </Button>
            )}
            <Button variant="primary" disabled={saving || loading} onClick={() => void handleSave(false)}>
              {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Save asset'}
            </Button>
          </div>
        }
      />

      {toast && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--r-md)',
            background: 'var(--c-success-bg)',
            color: 'var(--c-success-fg)',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {toast}
        </div>
      )}

      {error && <ErrorBanner message={error} />}

      {loading ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={5} />
          <CardSkeleton lines={5} />
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSave(false);
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 960 }}
        >
          {/* Section 1: Basic Details */}
          <section
            style={{
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-card)',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>Basic details</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <label style={labelStyle}>
                Asset name *
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Dell Latitude 7450 Laptop"
                  style={inputStyle}
                />
              </label>

              <label style={labelStyle}>
                Asset code {isEdit ? '(locked)' : '(leave blank to auto-generate)'}
                <input
                  type="text"
                  disabled={isEdit}
                  value={assetCode}
                  onChange={(e) => setAssetCode(e.target.value)}
                  placeholder="Auto e.g. AST-105019"
                  style={{ ...inputStyle, opacity: isEdit ? 0.7 : 1 }}
                />
              </label>

              <label style={labelStyle}>
                Category *
                <select value={categoryId} onChange={(e) => handleCategoryChange(e.target.value)} style={inputStyle}>
                  <option value="">Select category…</option>
                  {(lookups?.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Sub-category
                <select value={subCategoryId} onChange={(e) => setSubCategoryId(e.target.value)} style={inputStyle}>
                  <option value="">None</option>
                  {catSubCategories.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Manufacturer
                <select
                  value={manufacturerId}
                  onChange={(e) => {
                    setManufacturerId(e.target.value);
                    setModelId('');
                  }}
                  style={inputStyle}
                >
                  <option value="">None</option>
                  {(lookups?.manufacturers ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Model
                <select value={modelId} onChange={(e) => setModelId(e.target.value)} style={inputStyle}>
                  <option value="">None</option>
                  {mfgModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Serial number
                <input
                  type="text"
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  placeholder="e.g. DL7450-8KQ2"
                  style={inputStyle}
                />
              </label>

              <label style={labelStyle}>
                Condition
                <select value={condition} onChange={(e) => setCondition(e.target.value)} style={inputStyle}>
                  {ASSET_CONDITION_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                  {condition && !(ASSET_CONDITION_OPTIONS as readonly string[]).includes(condition) && (
                    <option value={condition}>{condition}</option>
                  )}
                </select>
              </label>

              {!isEdit && (
                <label style={labelStyle}>
                  Quantity (1–50)
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={quantityInput}
                    onChange={(e) => setQuantityInput(e.target.value)}
                    onBlur={() => setQuantityInput(String(quantity))}
                    style={inputStyle}
                  />
                </label>
              )}
            </div>

            <label style={labelStyle}>
              Description / Notes
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Specifications, accessories, or deployment notes"
                style={{
                  padding: 10,
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  fontSize: 14,
                  fontFamily: 'var(--font-body)',
                }}
              />
            </label>
          </section>

          {/* Section 2: Location & Custody */}
          <section
            style={{
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-card)',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>Location and custody</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <label style={labelStyle}>
                Branch *
                <select value={branchId} onChange={(e) => handleBranchChange(e.target.value)} style={inputStyle}>
                  <option value="">Select branch…</option>
                  {(lookups?.branches ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Location *
                <select value={locationId} onChange={(e) => setLocationId(e.target.value)} style={inputStyle}>
                  <option value="">Select location…</option>
                  {branchLocations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.code})
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Custodian (Employee)
                <select
                  value={custodianEmployeeId}
                  onChange={(e) => setCustodianEmployeeId(e.target.value)}
                  style={inputStyle}
                >
                  <option value="">Unassigned</option>
                  {(lookups?.employees ?? []).map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name} ({emp.code})
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Status
                <select value={status} disabled={Boolean(MANAGED_STATUS[status])} onChange={(e) => setStatus(e.target.value)} style={inputStyle}>
                  <option value="in_use">In use</option>
                  <option value="in_store">In store</option>
                  {MANAGED_STATUS[status] && <option value={status}>{MANAGED_STATUS[status][0]}</option>}
                </select>
                {MANAGED_STATUS[status] && <span style={{ fontWeight: 400, fontSize: 12 }}>{MANAGED_STATUS[status][1]}</span>}
              </label>
            </div>
          </section>

          {/* Section 3: Purchase, Finance & Warranty */}
          <section
            style={{
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-card)',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
              Purchase, finance &amp; warranty
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <label style={labelStyle}>
                Vendor
                <select value={vendorId} onChange={(e) => setVendorId(e.target.value)} style={inputStyle}>
                  <option value="">None</option>
                  {(lookups?.vendors ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                PO number
                <input type="text" value={poNumber} onChange={(e) => setPoNumber(e.target.value)} style={inputStyle} />
              </label>

              <label style={labelStyle}>
                Invoice number
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  style={inputStyle}
                />
              </label>

              <label style={labelStyle}>
                Purchase date
                <input
                  type="date"
                  value={purchaseDate}
                  onChange={(e) => setPurchaseDate(e.target.value)}
                  style={inputStyle}
                />
              </label>

              {canViewFinancial && (
                <>
                  <label style={labelStyle}>
                    Purchase cost ({currency})
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={cost}
                      onChange={(e) => setCost(e.target.value)}
                      placeholder="0.00"
                      style={inputStyle}
                    />
                  </label>

                  <label style={labelStyle}>
                    GL account
                    <select value={glAccountId} onChange={(e) => setGlAccountId(e.target.value)} style={inputStyle}>
                      <option value="">None</option>
                      {(lookups?.glAccounts ?? []).map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.code} · {g.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label style={labelStyle}>
                    Depreciation method
                    <select
                      value={depreciationMethod}
                      onChange={(e) =>
                        setDepreciationMethod(e.target.value as 'straight_line' | 'declining_balance' | 'none')
                      }
                      style={inputStyle}
                    >
                      <option value="straight_line">Straight-line</option>
                      <option value="declining_balance">Declining balance</option>
                      <option value="none">None</option>
                    </select>
                  </label>

                  <label style={labelStyle}>
                    Useful life (months)
                    <input
                      type="number"
                      min="1"
                      value={usefulLifeMonths}
                      onChange={(e) => setUsefulLifeMonths(e.target.value)}
                      style={inputStyle}
                    />
                  </label>

                  <label style={labelStyle}>
                    Salvage value ({currency})
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={salvageValue}
                      onChange={(e) => setSalvageValue(e.target.value)}
                      style={inputStyle}
                    />
                  </label>
                </>
              )}

              <label style={labelStyle}>
                Cost centre
                <select value={costCentreId} onChange={(e) => setCostCentreId(e.target.value)} style={inputStyle}>
                  <option value="">None</option>
                  {(lookups?.costCentres ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label style={labelStyle}>
                Warranty start
                <input
                  type="date"
                  value={warrantyStart}
                  onChange={(e) => setWarrantyStart(e.target.value)}
                  style={inputStyle}
                />
              </label>

              <label style={labelStyle}>
                Warranty end
                <input
                  type="date"
                  value={warrantyEnd}
                  onChange={(e) => setWarrantyEnd(e.target.value)}
                  style={inputStyle}
                />
              </label>

              <label style={labelStyle}>
                AMC end
                <input type="date" value={amcEnd} onChange={(e) => setAmcEnd(e.target.value)} style={inputStyle} />
              </label>
            </div>
          </section>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <Link
              to={isEdit && id ? `/assets/${id}` : '/assets'}
              style={{
                height: 40,
                padding: '0 16px',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-border-input)',
                background: 'var(--c-card)',
                color: 'var(--c-text)',
                fontWeight: 600,
                fontSize: 14,
                display: 'inline-flex',
                alignItems: 'center',
                textDecoration: 'none',
              }}
            >
              Cancel
            </Link>
            {!isEdit && (
              <Button
                type="button"
                variant="secondary"
                disabled={saving}
                onClick={() => void handleSave(true)}
              >
                {saving ? 'Saving…' : 'Save & add another'}
              </Button>
            )}
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Save asset'}
            </Button>
          </div>
        </form>
      )}
    </AppShell>
  );
}
