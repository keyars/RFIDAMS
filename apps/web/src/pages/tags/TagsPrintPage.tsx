import { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { useActivity } from '../../context/ActivityContext';
import { useJobs } from '../../context/JobsContext';
import { escapeZplFhValue } from '../../services/security';

type TagsView = 'print' | 'batches' | 'batch' | 'types';
type BatchStatus = 'Generating' | 'Ready' | 'Applied' | 'Voided';

const BATCH_STATUS_COLORS: Record<BatchStatus, [string, string]> = {
  Ready: ['#E7F6EC', '#126B34'],
  Generating: ['#F1ECFE', '#5B21B6'],
  Voided: ['#EEF1F6', '#3B4A63'],
  Applied: ['#E6F3FB', '#035C8F'],
};

interface TagTypeOption {
  id: string;
  name: string;
  size: string;
  tpl: string;
  badge?: string;
}

const TAG_TYPES: TagTypeOption[] = [
  { id: 'on-metal', name: 'On-metal', size: '50 × 20 mm · UHF', tpl: 'v3 · encodes EPC', badge: 'Category default' },
  { id: 'label', name: 'Label', size: '70 × 30 mm · UHF', tpl: 'v2 · encodes EPC' },
  { id: 'hard-tag', name: 'Hard tag', size: '86 × 54 mm · UHF', tpl: 'v1 · barcode + QR' },
  { id: 'cable-tie', name: 'Cable-tie', size: '120 × 12 mm · UHF', tpl: 'v1 · encodes EPC' },
];

const PREVIEW_LABELS = [
  { n: '1', name: 'Dell Latitude 5440', code: 'AST-000427', epc: 'E280…0427' },
  { n: '2', name: 'Dell Latitude 7450', code: 'AST-000436', epc: 'E280…0436' },
  { n: '3', name: 'Dell Latitude 5440', code: 'AST-000442', epc: 'E280…0442' },
  { n: '4', name: 'HP ProBook 450', code: 'AST-000447', epc: 'E280…0447' },
];

interface RecentBatch {
  id: string;
  status: BatchStatus;
  scope: string;
  meta: string;
  pct?: string;
}

const RECENT_BATCHES: RecentBatch[] = [
  { id: 'PB-2044', status: 'Generating', scope: 'Abu Dhabi › Admin F1 · Furniture', meta: '1,240 labels · 62%', pct: '62%' },
  { id: 'PB-2041', status: 'Ready', scope: 'Sharjah DC › Rack Zone B · Tools', meta: '412 labels · 8 min ago' },
  { id: 'PB-2038', status: 'Applied', scope: 'Dubai HQ › Floor 2 · IT equipment', meta: '960 labels · 941 confirmed on handheld' },
  { id: 'PB-2031', status: 'Ready', scope: 'Al Ain › Clinic · Medical', meta: '288 labels · yesterday' },
  { id: 'PB-2027', status: 'Voided', scope: 'Jebel Ali Yard · Vehicles', meta: '64 labels · wrong tag type' },
];

interface BatchRow {
  id: string;
  scope: string;
  type: string;
  labels: string;
  confirmed: string;
  pct: string;
  when: string;
  by: string;
  status: BatchStatus;
}

const ALL_BATCHES: BatchRow[] = [
  { id: 'PB-2044', scope: 'Abu Dhabi › Admin F1 · Furniture', type: 'Label 70×30 · v2', labels: '1,240', confirmed: '0', pct: '0%', when: 'Today 10:02', by: 'Branch Manager', status: 'Generating' },
  { id: 'PB-2041', scope: 'Sharjah DC › Rack Zone B · Tools', type: 'Cable-tie · v1', labels: '412', confirmed: '168', pct: '41%', when: 'Today 09:40', by: 'Tagging operator', status: 'Ready' },
  { id: 'PB-2038', scope: 'Dubai HQ › Floor 2 · IT equipment', type: 'On-metal 50×20 · v3', labels: '960', confirmed: '941', pct: '98%', when: '1 Dec 2026', by: 'Company Admin', status: 'Applied' },
  { id: 'PB-2035', scope: 'Dubai HQ › Floor 3 · Laptops', type: 'On-metal 50×20 · v3', labels: '380', confirmed: '380', pct: '100%', when: '30 Nov 2026', by: 'Company Admin', status: 'Applied' },
  { id: 'PB-2031', scope: 'Al Ain › Clinic · Medical', type: 'High-temp · v1', labels: '288', confirmed: '0', pct: '0%', when: 'Yesterday', by: 'Branch Manager', status: 'Ready' },
  { id: 'PB-2027', scope: 'Jebel Ali Yard · Vehicles', type: 'On-metal 70×25 · v1', labels: '64', confirmed: '0', pct: '0%', when: '28 Nov 2026', by: 'Tagging operator', status: 'Voided' },
  { id: 'PB-2019', scope: 'Fujairah Site · Machinery', type: 'Hard tag · v1', labels: '204', confirmed: '197', pct: '97%', when: '24 Nov 2026', by: 'Branch Manager', status: 'Applied' },
];

const BATCH_TILES = [
  { label: 'Labels', value: '412', sub: '1 file · walk order', tint: '#F7F9FC', text: '#4A5A78' },
  { label: 'Confirmed on handheld', value: '168', sub: 'HH-12 · batch confirm, live', tint: '#F3EEFE', text: '#5B21B6' },
  { label: 'Not confirmed yet', value: '244', sub: 'printed, not yet read', tint: '#FFF4E0', text: '#8A4B00' },
  { label: 'Voided', value: '0', sub: 'lost or misprinted labels', tint: '#EEF1F6', text: '#3B4A63' },
];

const LABEL_STATE_COLORS: Record<string, [string, string]> = {
  Applied: ['#E7F6EC', '#126B34'],
  Printed: ['#F1ECFE', '#5B21B6'],
  Voided: ['#EEF1F6', '#3B4A63'],
};

const BATCH_LABELS = [
  { n: '1', code: 'AST-118204', name: 'Cordless drill 18V', epc: 'E280…8204', state: 'Applied' },
  { n: '2', code: 'AST-118205', name: 'Cordless drill 18V', epc: 'E280…8205', state: 'Applied' },
  { n: '3', code: 'AST-118211', name: 'Angle grinder', epc: 'E280…8211', state: 'Applied' },
  { n: '4', code: 'AST-118212', name: 'Angle grinder', epc: 'E280…8212', state: 'Printed' },
  { n: '5', code: 'AST-118230', name: 'Torque wrench', epc: 'E280…8230', state: 'Printed' },
  { n: '6', code: 'AST-118231', name: 'Torque wrench', epc: 'E280…8231', state: 'Printed' },
];

const DOWNLOAD_LOG = [
  { who: 'Tagging operator', when: 'Today 09:41', ip: '10.20.4.17' },
  { who: 'Tagging operator', when: 'Today 09:58 (reprint 3 labels)', ip: '10.20.4.17' },
];

const TYPE_CARDS = [
  { name: 'On-metal', code: 'TT-OM50', size: '50 × 20 mm', surface: 'Metal', tpl: 'v3 · encodes EPC', assets: '412,060', w: 100, h: 40 },
  { name: 'Label', code: 'TT-LB70', size: '70 × 30 mm', surface: 'Paper / plastic', tpl: 'v2 · encodes EPC', assets: '486,330', w: 140, h: 60 },
  { name: 'Hard tag', code: 'TT-HT86', size: '86 × 54 mm', surface: 'Screw-mount', tpl: 'v1 · barcode + QR', assets: '224,120', w: 110, h: 69 },
  { name: 'Cable-tie', code: 'TT-CT120', size: '120 × 12 mm', surface: 'Cables, tools', tpl: 'v1 · encodes EPC', assets: '28,640', w: 180, h: 18 },
  { name: 'High-temp', code: 'TT-HTMP', size: '40 × 15 mm', surface: 'Autoclave items', tpl: 'v1 · encodes EPC', assets: '9,420', w: 80, h: 30 },
];

function buildBarcodeBars(): Array<{ x: number; w: number }> {
  let seed = 7;
  let x = 0;
  const bars: Array<{ x: number; w: number }> = [];
  while (x < 196) {
    seed = (seed * 9301 + 49297) % 233280;
    const w = 1 + Math.floor((seed / 233280) * 3.2);
    bars.push({ x, w });
    seed = (seed * 9301 + 49297) % 233280;
    x += w + 1 + Math.floor((seed / 233280) * 3);
  }
  return bars;
}

const BARCODE_BARS = buildBarcodeBars();

export function TagsPrintPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { id: batchId } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const { recordActivity } = useActivity();
  const { enqueueJob } = useJobs();

  const viewState = searchParams.get('state');

  const view: TagsView = useMemo(() => {
    if (location.pathname.startsWith('/tags/types')) return 'types';
    if (location.pathname.startsWith('/tags/batches')) {
      return batchId ? 'batch' : 'batches';
    }
    return 'print';
  }, [location.pathname, batchId]);

  const [selectedTagType, setSelectedTagType] = useState<string>('on-metal');
  const [printOrder, setPrintOrder] = useState<'walk' | 'code'>('walk');
  const [labelsPerFile, setLabelsPerFile] = useState<string>('500 (1 file)');
  const [batchFilter, setBatchFilter] = useState<'All' | BatchStatus>('All');
  const [selectedLabelNums, setSelectedLabelNums] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  const pageTitle =
    view === 'print'
      ? 'Print tags'
      : view === 'batches'
      ? 'Print batches'
      : view === 'batch'
      ? `Print batch ${batchId ?? 'PB-2041'}`
      : 'Tag types';

  const statusCounts = useMemo(() => {
    const map: Record<string, number> = { All: ALL_BATCHES.length };
    for (const b of ALL_BATCHES) {
      map[b.status] = (map[b.status] ?? 0) + 1;
    }
    return map;
  }, []);

  const filteredBatches = useMemo(
    () => ALL_BATCHES.filter((b) => batchFilter === 'All' || b.status === batchFilter),
    [batchFilter]
  );

  const handleGenerateZpl = () => {
    const safeName = escapeZplFhValue(PREVIEW_LABELS[0].name);
    enqueueJob({
      title: 'Print batch PB-2045 · 380 labels (.zpl)',
      kind: 'zpl',
      status: 'running',
      progress: 35,
      detail: `On-metal 50 × 20 · escaped ZPL (${safeName})`,
      format: 'ZPL',
    });
    recordActivity({
      who: 'Company Admin',
      module: 'tags',
      summary: 'Generated ZPL print batch PB-2045 (380 labels, 5-min download link)',
      from: 'Web admin',
      relatedPath: '/tags/batches/PB-2041',
      relatedLabel: 'PB-2045',
    });
    setFeedback('Generating 380 escaped ZPL labels (PB-2045). Download link will stay valid for 5 minutes.');
  };

  const handleDownloadZpl = (id: string) => {
    recordActivity({
      who: 'Company Admin',
      module: 'tags',
      summary: `Downloaded .zpl file for batch ${id} (link expires in 5 min)`,
      from: 'Web admin',
      relatedPath: `/tags/batches/${id}`,
      relatedLabel: id,
    });
    setFeedback(`Downloaded ${id}.zpl. Link expires in 5 minutes and this download has been logged.`);
  };

  const toggleLabelSelection = (n: string) => {
    setSelectedLabelNums((prev) =>
      prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n]
    );
  };

  const allLabelsSelected = selectedLabelNums.length === BATCH_LABELS.length;

  return (
    <AppShell activeModule="tags">
      <PageHeader
        module="tags"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Tags & Printing' }]}
        title={pageTitle}
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Tags and printing"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'print', label: 'Print tags', to: '/tags/print' },
            { key: 'batches', label: 'Print batches', to: '/tags/batches' },
            { key: 'types', label: 'Tag types', to: '/tags/types' },
          ] as const
        ).map((t) => {
          const active = view === t.key || (t.key === 'batches' && view === 'batch');
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => navigate(t.to)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${active ? '#7C3AED' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: active ? '#5B21B6' : '#4A5A78',
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          );
        })}
        <Link
          to="/tags/templates"
          role="tab"
          aria-selected={false}
          style={{
            height: 40,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            borderBottom: '2px solid transparent',
            font: '600 14px Inter, sans-serif',
            color: '#4A5A78',
            textDecoration: 'none',
          }}
        >
          ZPL templates
        </Link>
      </div>

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#F3EEFE',
            color: '#5B21B6',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: 'transparent', color: '#5B21B6', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load tagging data. Retry to reconnect to the print batch service."
          onRetry={() => navigate(location.pathname)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={4} />
          <TableSkeleton rows={5} columns={6} />
        </div>
      ) : (
        <>
          {/* PRINT TAGS TAB */}
          {view === 'print' && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
              <div style={{ flex: '999 1 600px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Step 1: Choose assets */}
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: '#7C3AED',
                        color: '#FFFFFF',
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      1
                    </span>
                    <h2 style={{ margin: 0, flex: 1, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Choose assets
                    </h2>
                    <button
                      type="button"
                      onClick={() => navigate('/assets')}
                      style={{
                        height: 32,
                        padding: '0 10px',
                        border: 0,
                        background: 'transparent',
                        font: '600 13px Inter, sans-serif',
                        color: '#1F5EFF',
                        cursor: 'pointer',
                      }}
                    >
                      Change
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {['Dubai HQ › Tower A › Floor 3', 'IT equipment › Laptops', 'Untagged only'].map((chip) => (
                      <span
                        key={chip}
                        style={{
                          padding: '6px 10px',
                          borderRadius: 9,
                          background: '#F3EEFE',
                          color: '#5B21B6',
                          fontSize: 13,
                          fontWeight: 600,
                        }}
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, fontSize: 13, color: '#4A5A78' }}>
                    <span>
                      <strong style={{ fontSize: 20, color: '#0B1B3F', fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
                        380
                      </strong>{' '}
                      labels to print
                    </span>
                    <span>32 already tagged (skipped)</span>
                    <span>0 without a barcode value</span>
                  </div>
                </section>

                {/* Step 2: Tag type */}
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: '#7C3AED',
                        color: '#FFFFFF',
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      2
                    </span>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Tag type
                    </h2>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                    {TAG_TYPES.map((t) => {
                      const sel = selectedTagType === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          aria-pressed={sel}
                          onClick={() => setSelectedTagType(t.id)}
                          style={{
                            textAlign: 'left',
                            padding: 12,
                            border: sel ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                            borderRadius: 12,
                            background: sel ? '#F7F3FF' : '#FFFFFF',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            fontFamily: 'Inter, sans-serif',
                            color: '#0B1B3F',
                            cursor: 'pointer',
                          }}
                        >
                          <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                            <span style={{ fontSize: 14, fontWeight: 700 }}>{t.name}</span>
                            {t.badge && (
                              <span style={{ fontSize: 11, fontWeight: 600, color: sel ? '#5B21B6' : '#6B7A95' }}>
                                {t.badge}
                              </span>
                            )}
                          </span>
                          <span style={{ fontSize: 12, color: '#4A5A78' }}>{t.size}</span>
                          <span style={{ fontSize: 12, color: '#4A5A78' }}>Template {t.tpl}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Step 3: Print order and files */}
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: '#7C3AED',
                        color: '#FFFFFF',
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      3
                    </span>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Print order and files
                    </h2>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-end' }}>
                    <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Order</legend>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            height: 40,
                            padding: '0 12px',
                            border: printOrder === 'walk' ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                            borderRadius: 10,
                            background: printOrder === 'walk' ? '#F7F3FF' : '#FFFFFF',
                            fontSize: 13,
                            fontWeight: printOrder === 'walk' ? 600 : 500,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="radio"
                            name="order"
                            checked={printOrder === 'walk'}
                            onChange={() => setPrintOrder('walk')}
                          />
                          Walk order (room, then category)
                        </label>
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            height: 40,
                            padding: '0 12px',
                            border: printOrder === 'code' ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                            borderRadius: 10,
                            background: printOrder === 'code' ? '#F7F3FF' : '#FFFFFF',
                            fontSize: 13,
                            fontWeight: printOrder === 'code' ? 600 : 500,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="radio"
                            name="order"
                            checked={printOrder === 'code'}
                            onChange={() => setPrintOrder('code')}
                          />
                          Asset code
                        </label>
                      </div>
                    </fieldset>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                      Labels per file
                      <select
                        value={labelsPerFile}
                        onChange={(e) => setLabelsPerFile(e.target.value)}
                        style={{
                          height: 40,
                          padding: '0 10px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 10,
                          font: '400 13px Inter, sans-serif',
                          color: '#0B1B3F',
                          background: '#FFFFFF',
                        }}
                      >
                        <option>500 (1 file)</option>
                        <option>100 (4 files)</option>
                      </select>
                    </label>
                  </div>
                </section>

                {/* Step 4: Preview */}
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: '50%',
                        background: '#7C3AED',
                        color: '#FFFFFF',
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      4
                    </span>
                    <h2 style={{ margin: 0, flex: 1, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Preview
                    </h2>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>Label 1 of 380</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
                    <div style={{ flex: '0 0 auto', padding: 16, borderRadius: 12, background: '#EEF1F6' }}>
                      <div
                        style={{
                          width: 340,
                          height: 146,
                          background: '#FFFFFF',
                          borderRadius: 6,
                          boxShadow: '0 1px 3px rgba(11,27,63,0.15)',
                          padding: 12,
                          boxSizing: 'border-box',
                          display: 'flex',
                          gap: 10,
                          fontFamily: 'Inter, sans-serif',
                          color: '#000000',
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                          <span style={{ fontSize: 14, fontWeight: 700 }}>Dell Latitude 5440</span>
                          <svg width="200" height="48" viewBox="0 0 200 48" role="img" aria-label="Barcode AST-000427">
                            {BARCODE_BARS.map((b, i) => (
                              <rect key={i} x={b.x} y={0} width={b.w} height={48} fill="#000000" />
                            ))}
                          </svg>
                          <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.1em' }}>AST-000427</span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between' }}>
                          <svg width="84" height="84" viewBox="0 0 21 21" role="img" aria-label="QR code" shapeRendering="crispEdges">
                            <path
                              d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2zM14 0h7v7h-7zM15 1v5h5V1zM16 2h3v3h-3zM0 14h7v7H0zM1 15v5h5v-5zM2 16h3v3H2zM8 1h2v2H8zM11 0h1v3h-1zM9 4h3v2H9zM8 8h1v3H8zM10 9h3v1h-3zM14 8h2v2h-2zM18 8h3v1h-3zM1 9h3v2H1zM5 8h1v2H5zM11 11h2v2h-2zM15 11h3v1h-3zM8 14h2v1H8zM12 14h1v3h-1zM14 15h3v2h-3zM19 14h2v2h-2zM8 17h3v1H8zM16 18h1v3h-1zM18 19h3v1h-3zM9 19h2v2H9z"
                              fill="#000000"
                            />
                          </svg>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 700 }}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#000000" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                              <path d="M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0" />
                            </svg>
                            RFID
                          </span>
                        </div>
                      </div>
                    </div>

                    <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#6B7A95' }}>
                        Field values (first 4 labels)
                      </span>
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                          <thead>
                            <tr style={{ textAlign: 'left', color: '#4A5A78' }}>
                              <th style={{ padding: '6px 8px', fontWeight: 600 }}>#</th>
                              <th style={{ padding: '6px 8px', fontWeight: 600 }}>asset_name</th>
                              <th style={{ padding: '6px 8px', fontWeight: 600 }}>barcode_value</th>
                              <th style={{ padding: '6px 8px', fontWeight: 600 }}>epc</th>
                            </tr>
                          </thead>
                          <tbody>
                            {PREVIEW_LABELS.map((l) => (
                              <tr key={l.n} style={{ borderTop: '1px solid #EEF1F6' }}>
                                <td style={{ padding: '6px 8px', color: '#6B7A95' }}>{l.n}</td>
                                <td style={{ padding: '6px 8px' }}>{l.name}</td>
                                <td style={{ padding: '6px 8px', fontFamily: 'ui-monospace, monospace' }}>{l.code}</td>
                                <td style={{ padding: '6px 8px', fontFamily: 'ui-monospace, monospace', color: '#33415C' }}>{l.epc}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                        Values are escaped before they go into the ZPL, so names with ^ or ~ can never add printer commands.
                      </p>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'flex-end', borderTop: '1px solid #EEF1F6', paddingTop: 14 }}>
                    <button
                      type="button"
                      onClick={() => {
                        recordActivity({
                          who: 'Company Admin',
                          module: 'tags',
                          summary: 'Saved tagging job for 380 laptops (sent to handhelds without ZPL print)',
                          from: 'Web admin',
                          relatedPath: '/tags/batches',
                          relatedLabel: 'Tagging job',
                        });
                        setFeedback('Saved as a handheld tagging job (380 assets queued for Chainway devices).');
                      }}
                      style={{
                        height: 44,
                        padding: '0 16px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 10,
                        background: '#FFFFFF',
                        font: '600 14px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Save as tagging job only
                    </button>
                    <button
                      type="button"
                      onClick={handleGenerateZpl}
                      style={{
                        height: 44,
                        padding: '0 20px',
                        border: 0,
                        borderRadius: 10,
                        background: '#1F5EFF',
                        font: '600 14px Inter, sans-serif',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                      }}
                    >
                      Generate 380 labels (.zpl)
                    </button>
                  </div>
                </section>
              </div>

              {/* Right: Recent print batches */}
              <aside
                aria-label="Recent print batches"
                style={{
                  flex: '1 1 358px',
                  minWidth: 0,
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Recent print batches
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('/tags/batches')}
                    style={{
                      border: 0,
                      background: 'transparent',
                      padding: 0,
                      font: '600 13px Inter, sans-serif',
                      color: '#1F5EFF',
                      cursor: 'pointer',
                    }}
                  >
                    All batches
                  </button>
                </div>

                {RECENT_BATCHES.map((b) => {
                  const [sBg, sFg] = BATCH_STATUS_COLORS[b.status];
                  const ready = b.status === 'Ready' || b.status === 'Applied';
                  return (
                    <div
                      key={b.id}
                      style={{
                        padding: 12,
                        border: '1px solid #EEF1F6',
                        borderRadius: 12,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <button
                          type="button"
                          onClick={() => navigate(`/tags/batches/${b.id}`)}
                          style={{
                            border: 0,
                            background: 'transparent',
                            padding: 0,
                            font: '700 13px Inter, sans-serif',
                            color: '#1F5EFF',
                            cursor: 'pointer',
                          }}
                        >
                          {b.id}
                        </button>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: sBg,
                            color: sFg,
                            fontSize: 11,
                            fontWeight: 600,
                          }}
                        >
                          {b.status}
                        </span>
                      </div>
                      <span style={{ fontSize: 13 }}>{b.scope}</span>
                      {b.status === 'Generating' && (
                        <div style={{ height: 6, borderRadius: 999, background: '#EEF1F6' }}>
                          <div style={{ height: 6, borderRadius: 999, width: b.pct ?? '0%', background: '#7C3AED' }} />
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12, color: '#6B7A95' }}>
                        <span>{b.meta}</span>
                        {ready && (
                          <span style={{ display: 'flex', gap: 10 }}>
                            <a
                              href={`#download-${b.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                handleDownloadZpl(b.id);
                              }}
                              style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
                            >
                              Download
                            </a>
                            <a
                              href={`#reprint-${b.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                navigate(`/tags/batches/${b.id}`);
                              }}
                              style={{ fontWeight: 600, color: '#4A5A78', textDecoration: 'none' }}
                            >
                              Reprint
                            </a>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
                <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                  Download links last 5 minutes and every download is logged. Applied labels are confirmed on the handheld, never here.
                </p>
              </aside>
            </div>
          )}

          {/* PRINT BATCHES LIST TAB */}
          {view === 'batches' && (
            <section
              aria-label="Print batches"
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '14px 16px' }}>
                {(['All', 'Generating', 'Ready', 'Applied', 'Voided'] as const).map((status) => {
                  const on = batchFilter === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setBatchFilter(status)}
                      style={{
                        height: 34,
                        padding: '0 12px',
                        border: on ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                        borderRadius: 999,
                        background: on ? '#F3EEFE' : '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: on ? '#5B21B6' : '#33415C',
                        cursor: 'pointer',
                      }}
                    >
                      {status} · {statusCounts[status] ?? 0}
                    </button>
                  );
                })}
                <span style={{ marginLeft: 'auto', fontSize: 12, color: '#6B7A95' }}>
                  Batches older than 90 days are archived
                </span>
              </div>

              {filteredBatches.length === 0 ? (
                <div style={{ padding: 24 }}>
                  <EmptyState
                    module="tags"
                    message="No print batches match this status."
                    action={
                      <button
                        type="button"
                        onClick={() => setBatchFilter('All')}
                        style={{
                          height: 36,
                          padding: '0 14px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 10,
                          background: '#FFFFFF',
                          font: '600 13px Inter, sans-serif',
                          color: '#0B1B3F',
                          cursor: 'pointer',
                        }}
                      >
                        Show all batches
                      </button>
                    }
                  />
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 820, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Batch</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Assets</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Tag type</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Labels</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Confirmed on handheld</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Created</th>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBatches.map((b) => {
                        const [sBg, sFg] = BATCH_STATUS_COLORS[b.status];
                        return (
                          <tr key={b.id} style={{ borderTop: '1px solid #EEF1F6' }}>
                            <td style={{ padding: '10px 16px' }}>
                              <button
                                type="button"
                                onClick={() => navigate(`/tags/batches/${b.id}`)}
                                style={{
                                  border: 0,
                                  background: 'transparent',
                                  padding: 0,
                                  font: '700 13px Inter, sans-serif',
                                  color: '#1F5EFF',
                                  cursor: 'pointer',
                                }}
                              >
                                {b.id}
                              </button>
                            </td>
                            <td style={{ padding: '10px 12px', color: '#33415C' }}>{b.scope}</td>
                            <td style={{ padding: '10px 12px', color: '#33415C' }}>{b.type}</td>
                            <td style={{ padding: '10px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{b.labels}</td>
                            <td style={{ padding: '10px 12px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <div style={{ width: 90, height: 8, borderRadius: 999, background: '#EEF1F6' }}>
                                  <div style={{ height: 8, borderRadius: 999, width: b.pct, background: '#7C3AED' }} />
                                </div>
                                <span style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                                  {b.confirmed} of {b.labels}
                                </span>
                              </div>
                            </td>
                            <td style={{ padding: '10px 12px', color: '#33415C' }}>
                              <div style={{ display: 'flex', flexDirection: 'column' }}>
                                <span>{b.when}</span>
                                <span style={{ fontSize: 12, color: '#6B7A95' }}>{b.by}</span>
                              </div>
                            </td>
                            <td style={{ padding: '10px 16px' }}>
                              <span
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 999,
                                  background: sBg,
                                  color: sFg,
                                  fontSize: 12,
                                  fontWeight: 600,
                                }}
                              >
                                {b.status}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* BATCH DETAIL VIEW */}
          {view === 'batch' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => navigate('/tags/batches')}
                    style={{
                      alignSelf: 'flex-start',
                      border: 0,
                      background: 'transparent',
                      padding: 0,
                      font: '600 13px Inter, sans-serif',
                      color: '#1F5EFF',
                      cursor: 'pointer',
                    }}
                  >
                    ← All print batches
                  </button>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                      {batchId ?? 'PB-2041'}
                    </h2>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: 999,
                        background: '#E7F6EC',
                        color: '#126B34',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      Ready
                    </span>
                    <span style={{ fontSize: 13, color: '#4A5A78' }}>
                      Sharjah DC › Rack Zone B · Tools · Cable-tie template v1
                    </span>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setFeedback(`Voided ${selectedLabelNums.length || 1} selected label(s) in ${batchId ?? 'PB-2041'}.`)}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #F3C1C1',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#A61B1B',
                      cursor: 'pointer',
                    }}
                  >
                    Void selected
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeedback(`Prepared reprint ZPL for ${selectedLabelNums.length || 3} selected labels using template v1.`)}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#0B1B3F',
                      cursor: 'pointer',
                    }}
                  >
                    Reprint selected
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadZpl(batchId ?? 'PB-2041')}
                    style={{
                      height: 38,
                      padding: '0 14px',
                      border: 0,
                      borderRadius: 10,
                      background: '#1F5EFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    Download .zpl
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                {BATCH_TILES.map((t) => (
                  <div
                    key={t.label}
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: t.tint,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: t.text }}>{t.label}</span>
                    <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                      {t.value}
                    </span>
                    <span style={{ fontSize: 12, color: '#4A5A78' }}>{t.sub}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
                <section
                  aria-label="Labels"
                  style={{
                    flex: '999 1 562px',
                    minWidth: 0,
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Labels in print order
                    </h3>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>Showing 6 of 412</span>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', minWidth: 600, borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                          <th style={{ padding: '10px 14px', width: 30 }}>
                            <input
                              type="checkbox"
                              aria-label="Select all labels"
                              checked={allLabelsSelected}
                              onChange={() =>
                                setSelectedLabelNums(allLabelsSelected ? [] : BATCH_LABELS.map((l) => l.n))
                              }
                            />
                          </th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>#</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Asset</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Planned EPC</th>
                          <th style={{ padding: '10px 14px', fontSize: 12, fontWeight: 600 }}>State</th>
                        </tr>
                      </thead>
                      <tbody>
                        {BATCH_LABELS.map((l) => {
                          const [bg, fg] = LABEL_STATE_COLORS[l.state] ?? ['#EEF1F6', '#3B4A63'];
                          return (
                            <tr key={l.n} style={{ borderTop: '1px solid #EEF1F6' }}>
                              <td style={{ padding: '10px 14px' }}>
                                <input
                                  type="checkbox"
                                  aria-label={`Select label ${l.n}`}
                                  checked={selectedLabelNums.includes(l.n)}
                                  onChange={() => toggleLabelSelection(l.n)}
                                />
                              </td>
                              <td style={{ padding: '10px 12px', color: '#6B7A95', fontVariantNumeric: 'tabular-nums' }}>
                                {l.n}
                              </td>
                              <td style={{ padding: '10px 12px' }}>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                  <span style={{ fontWeight: 600 }}>{l.code}</span>
                                  <span style={{ fontSize: 12, color: '#6B7A95' }}>{l.name}</span>
                                </div>
                              </td>
                              <td style={{ padding: '10px 12px', fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                                {l.epc}
                              </td>
                              <td style={{ padding: '10px 14px' }}>
                                <span
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: 999,
                                    background: bg,
                                    color: fg,
                                    fontSize: 12,
                                    fontWeight: 600,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {l.state}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>

                <section
                  aria-label="Download log"
                  style={{
                    flex: '1 1 334px',
                    minWidth: 0,
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 16,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <h3 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Downloads
                  </h3>
                  {DOWNLOAD_LOG.map((d, i) => (
                    <div
                      key={i}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                        padding: 10,
                        borderRadius: 10,
                        background: '#F7F9FC',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{d.who}</span>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>
                        {d.when} · {d.ip}
                      </span>
                    </div>
                  ))}
                  <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                    One file · 412 labels · each download link expires after 5 minutes.
                  </p>
                </section>
              </div>
            </div>
          )}

          {/* TAG TYPES TAB */}
          {view === 'types' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: '#4A5A78' }}>
                  Each tag type has one current ZPL template. Assets get their category&apos;s default tag type unless you pick another when printing.
                </span>
                <Link to="/masters/tag-types" style={{ fontSize: 13, fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>
                  Manage in Masters
                </Link>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 14 }}>
                {TYPE_CARDS.map((t) => (
                  <section
                    key={t.code}
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: 16,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        height: 86,
                        borderRadius: 10,
                        background: '#F3EEFE',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <span
                        style={{
                          width: t.w,
                          height: t.h,
                          borderRadius: 4,
                          background: '#FFFFFF',
                          border: '1px solid #C9B6F5',
                          boxShadow: '0 1px 2px rgba(91,33,182,0.15)',
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                      <h3 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                        {t.name}
                      </h3>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.code}</span>
                    </div>
                    <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px 12px' }}>
                      <div>
                        <dt style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#6B7A95' }}>Size</dt>
                        <dd style={{ margin: 0, fontSize: 13 }}>{t.size}</dd>
                      </div>
                      <div>
                        <dt style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#6B7A95' }}>Surface</dt>
                        <dd style={{ margin: 0, fontSize: 13 }}>{t.surface}</dd>
                      </div>
                      <div>
                        <dt style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#6B7A95' }}>Template</dt>
                        <dd style={{ margin: 0, fontSize: 13 }}>{t.tpl}</dd>
                      </div>
                      <div>
                        <dt style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#6B7A95' }}>Assets</dt>
                        <dd style={{ margin: 0, fontSize: 13 }}>{t.assets}</dd>
                      </div>
                    </dl>
                    <Link to="/tags/templates" style={{ fontSize: 13, fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>
                      Edit template →
                    </Link>
                  </section>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
