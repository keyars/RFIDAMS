import type { ModuleKey } from '../config/modules';

export interface DashboardKpiItem {
  module: ModuleKey;
  label: string;
  value: string;
  delta: string;
  good: boolean;
  spark: number[];
}

export interface DashboardData {
  kpis: DashboardKpiItem[];
  tagSegments: Array<{ name: string; pct: number; display: string; color: string }>;
  auditDays: Array<{ label: string; found: number; missing: number }>;
  categories: Array<{ name: string; pct: number; color: string }>;
  aging: Array<{ name: string; value: string; pct: string; color: string }>;
  liveSessions: Array<{
    percent: number;
    module: ModuleKey;
    place: string;
    meta: string;
    kind: string;
  }>;
  heatmap: Array<{
    name: string;
    avg: string;
    cells: Array<{ color: string; title: string }>;
  }>;
  dueSoon: Array<{
    n: string;
    name: string;
    module: ModuleKey;
    to: string;
  }>;
  recentActivity: Array<{
    id: string;
    module: ModuleKey;
    text: string;
    when: string;
  }>;
}

const HEAT_COLORS = ['#EEF1F6', '#B9E5C8', '#6CC48D', '#2E9E58', '#146C37'];
const BRANCH_NAMES = [
  'Dubai HQ',
  'Abu Dhabi',
  'Al Ain',
  'Sharjah DC',
  'Jebel Ali Yard',
  'Fujairah Site',
];

function buildHeatmap() {
  return BRANCH_NAMES.map((name, bi) => {
    let sum = 0;
    const cells: Array<{ color: string; title: string }> = [];
    for (let w = 0; w < 12; w++) {
      let v = (bi * 37 + w * 53 + (bi + 1) * (w + 2) * 11) % 100;
      v = Math.min(100, Math.round(40 + v * 0.6 - bi * 4));
      sum += v;
      cells.push({
        color: HEAT_COLORS[Math.min(4, Math.floor(v / 20))],
        title: `Week ${w + 1}: ${v}%`,
      });
    }
    return { name, cells, avg: `${Math.round(sum / 12)}%` };
  });
}

export function getDashboardMockData(branchId: string): DashboardData {
  const isAll = branchId === 'all';
  const factor = isAll ? 1 : 0.28;

  return {
    kpis: [
      {
        module: 'assets',
        label: 'Total assets',
        value: isAll ? '1,248,560' : Math.round(1248560 * factor).toLocaleString(),
        delta: isAll ? '+2,140 this week' : '+612 this week',
        good: true,
        spark: [3, 4, 4, 5, 6, 6, 7, 8, 8, 9],
      },
      {
        module: 'tags',
        label: 'Tagged',
        value: isAll ? '79.4%' : '82.1%',
        delta: '+3.1 pts',
        good: true,
        spark: [60, 63, 65, 68, 70, 72, 74, 76, 78, 79],
      },
      {
        module: 'audits',
        label: 'Audited today',
        value: isAll ? '18,420' : '5,240',
        delta: isAll ? '22 locations' : '7 locations',
        good: true,
        spark: [12, 15, 9, 4, 16, 18, 17, 8, 17, 18],
      },
      {
        module: 'locations',
        label: 'Audit coverage · 30 d',
        value: isAll ? '86%' : '89%',
        delta: '+4 pts',
        good: true,
        spark: [70, 72, 75, 77, 78, 80, 82, 83, 85, 86],
      },
      {
        module: 'missing',
        label: 'Missing assets',
        value: isAll ? '1,284' : '348',
        delta: '−8.2% vs last wk',
        good: true,
        spark: [16, 15, 15, 14, 14, 13.5, 13.4, 13.1, 13, 12.8],
      },
      {
        module: 'devices',
        label: 'Handhelds online',
        value: isAll ? '14 / 18' : '5 / 6',
        delta: isAll ? '4 offline' : '1 offline',
        good: false,
        spark: [12, 13, 15, 14, 16, 15, 14, 15, 14, 14],
      },
    ],
    tagSegments: [
      { name: 'Verified', pct: 52, display: '649,251', color: '#16A34A' },
      { name: 'Tagged', pct: 27.4, display: '342,105', color: '#0284C7' },
      { name: 'Tag printed', pct: 6.2, display: '77,410', color: '#7C3AED' },
      { name: 'Not tagged', pct: 14.4, display: '179,794', color: '#D5DCE8' },
    ],
    auditDays: [
      { label: '20', found: 14.2, missing: 0.4 },
      { label: '21', found: 16.8, missing: 0.3 },
      { label: '22', found: 15.1, missing: 0.5 },
      { label: '23', found: 9.4, missing: 0.2 },
      { label: '24', found: 4.2, missing: 0.1 },
      { label: '25', found: 17.9, missing: 0.4 },
      { label: '26', found: 18.6, missing: 0.3 },
      { label: '27', found: 19.2, missing: 0.3 },
      { label: '28', found: 16.4, missing: 0.2 },
      { label: '29', found: 17.1, missing: 0.3 },
      { label: '30', found: 8.8, missing: 0.1 },
      { label: '1', found: 3.9, missing: 0.1 },
      { label: '2', found: 18.1, missing: 0.3 },
      { label: '3', found: 18.4, missing: 0.2 },
    ],
    categories: [
      { name: 'IT equipment', pct: 31, color: '#0284C7' },
      { name: 'Furniture', pct: 24, color: '#CA8A04' },
      { name: 'Machinery', pct: 18, color: '#EA580C' },
      { name: 'Medical', pct: 11, color: '#0D9488' },
      { name: 'Vehicles', pct: 9, color: '#DB2777' },
      { name: 'Other', pct: 7, color: '#94A3B8' },
    ],
    aging: [
      { name: '0–7 days', value: '412', pct: '100%', color: '#FCA5A5' },
      { name: '8–30 days', value: '386', pct: '94%', color: '#F87171' },
      { name: '31–90 days', value: '291', pct: '71%', color: '#DC2626' },
      { name: 'Over 90 days', value: '195', pct: '47%', color: '#991B1B' },
    ],
    liveSessions: [
      {
        percent: 74,
        module: 'audits',
        place: 'Dubai HQ · Floor 3 · IT Store',
        meta: 'HH-07 · 742 of 1,000 · 12 min',
        kind: 'Audit',
      },
      {
        percent: 41,
        module: 'tags',
        place: 'Sharjah DC · Rack Zone B',
        meta: 'HH-12 · 168 of 412 · batch PB-2041',
        kind: 'Tagging',
      },
      {
        percent: 92,
        module: 'audits',
        place: 'Abu Dhabi · Admin Floor 1',
        meta: 'HH-03 · 315 of 342 · 6 min',
        kind: 'Audit',
      },
    ],
    heatmap: buildHeatmap(),
    dueSoon: [
      { n: '22', name: 'Audits due today', module: 'audits', to: '/audits/today' },
      {
        n: '38',
        name: 'Maintenance due this week',
        module: 'operations',
        to: '/operations/maintenance',
      },
      {
        n: '214',
        name: 'Warranties expiring in 30 days',
        module: 'masters',
        to: '/assets',
      },
      {
        n: '17',
        name: 'Overdue check-outs',
        module: 'missing',
        to: '/operations/check-outs',
      },
    ],
    recentActivity: [
      {
        id: '1',
        module: 'tags',
        text: 'Print batch PB-2041 · 412 labels downloaded',
        when: '8 min ago · Sharjah DC',
      },
      {
        id: '2',
        module: 'audits',
        text: 'Audit submitted · Floor 2 Finance · 3 missing',
        when: '21 min ago · Dubai HQ',
      },
      {
        id: '3',
        module: 'operations',
        text: 'Transfer TR-118 received · 48 assets',
        when: '1 h ago · Abu Dhabi',
      },
      {
        id: '4',
        module: 'devices',
        text: 'Handheld HH-18 enrolled',
        when: '2 h ago · Al Ain',
      },
      {
        id: '5',
        module: 'assets',
        text: 'Import completed · 12,400 assets',
        when: 'Today 09:12 · Company Admin',
      },
    ],
  };
}
