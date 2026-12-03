import { useState } from 'react';
import { MODULES, type ModuleKey } from '../../config/modules';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Tabs } from '../../components/navigation/Tabs';
import { SideMenu } from '../../components/navigation/SideMenu';
import {
  DashboardKpiCard,
  KpiCard,
} from '../../components/data-display/KpiCard';
import {
  Button,
  IconButton,
  LinkButton,
} from '../../components/primitives/Button';
import {
  CodeChip,
  CountPill,
  LiveDot,
  StatusBadge,
} from '../../components/primitives/Badge';
import { Card } from '../../components/primitives/Card';
import {
  SearchInput,
  TextArea,
  TextField,
} from '../../components/forms/TextField';
import {
  Checkbox,
  SelectField,
  ToggleSwitch,
} from '../../components/forms/SelectField';
import { ChoiceCard } from '../../components/forms/ChoiceCard';
import { TypedConfirmInput } from '../../components/forms/TypedConfirmInput';
import { FilterBar } from '../../components/filters/FilterBar';
import { FilterChip } from '../../components/filters/FilterChip';
import { BulkActionBar } from '../../components/table/BulkActionBar';
import { DataTable, type ColumnDef } from '../../components/table/DataTable';
import { DetailGrid } from '../../components/panels/DetailGrid';
import { SideDetailPanel } from '../../components/panels/SideDetailPanel';
import { ActivityDetailPanel } from '../../components/panels/ActivityDetailPanel';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { InfoBox } from '../../components/overlay/InfoBox';
import { Drawer } from '../../components/overlay/Drawer';
import { DonutChart } from '../../components/charts/DonutChart';
import { BarChart } from '../../components/charts/BarChart';
import { ForecastLineChart } from '../../components/charts/ForecastLineChart';
import { ProgressBar } from '../../components/charts/ProgressBar';
import { RingProgress } from '../../components/charts/RingProgress';
import { Timeline } from '../../components/data-display/Timeline';
import { StepList } from '../../components/data-display/StepList';
import { WizardHeader } from '../../components/data-display/WizardHeader';
import { LocationTree } from '../../components/data-display/LocationTree';
import { ZplCodeEditor } from '../../components/editors/ZplCodeEditor';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { ModuleIcon, UiIcon } from '../../components/icons/Icons';

interface SampleRow {
  code: string;
  name: string;
  category: string;
  status: string;
  value: string;
}

const SAMPLE_ROWS: SampleRow[] = [
  {
    code: 'AST-000412',
    name: 'Dell Latitude 7450',
    category: 'IT equipment',
    status: 'Verified',
    value: 'AED 5,850.00',
  },
  {
    code: 'AST-000413',
    name: 'HP LaserJet Pro M404',
    category: 'IT equipment',
    status: 'Tagged',
    value: 'AED 1,420.00',
  },
  {
    code: 'AST-000414',
    name: 'Herman Miller Aeron',
    category: 'Furniture',
    status: 'Missing',
    value: 'AED 4,600.00',
  },
];

const SAMPLE_ZPL = `^XA
^CI28
^FO24,20^A0N,26,26^FH_^FD{{asset_name}}^FS
^FO24,56^BY2^BCN,42,Y,N,N^FH_^FD{{barcode_value}}^FS
^RFW,H,2,12,1^FD{{epc}}^FS
^XZ`;

export function ComponentsShowcasePage() {
  const [activeTab, setActiveTab] = useState('all');
  const [sideMenuId, setSideMenuId] = useState('categories');
  const [choice, setChoice] = useState('walk');
  const [confirmCode, setConfirmCode] = useState('');
  const [toggleOn, setToggleOn] = useState(true);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(
    () => new Set(['AST-000412']),
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedTree, setSelectedTree] = useState('dxb-f3');
  const [zpl, setZpl] = useState(SAMPLE_ZPL);

  const columns: ColumnDef<SampleRow>[] = [
    {
      key: 'asset',
      header: 'Asset',
      render: (r) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <strong className="tabular-nums" style={{ color: 'var(--c-primary)' }}>
            {r.code}
          </strong>
          <span style={{ color: 'var(--c-text)' }}>{r.name}</span>
        </div>
      ),
    },
    { key: 'cat', header: 'Category', render: (r) => r.category },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <StatusBadge
          tone={
            r.status === 'Verified'
              ? 'success'
              : r.status === 'Missing'
                ? 'danger'
                : 'module'
          }
          module="assets"
        >
          {r.status}
        </StatusBadge>
      ),
    },
    {
      key: 'value',
      header: 'Value',
      align: 'right',
      render: (r) => r.value,
    },
  ];

  const moduleKeys = Object.keys(MODULES) as ModuleKey[];

  return (
    <AppShell activeModule="dashboard">
      <PageHeader
        module="dashboard"
        breadcrumbs={[{ label: 'Dev' }, { label: 'Components showcase' }]}
        title="Cobalt Signal components"
        count="16 groups"
        actions={
          <>
            <Button variant="secondary" onClick={() => setDrawerOpen(true)}>
              Open drawer
            </Button>
            <Button variant="primary" onClick={() => setModalOpen(true)}>
              Open window
            </Button>
          </>
        }
      />

      <Card>
        <h2
          style={{
            margin: '0 0 12px',
            fontFamily: 'var(--font-heading)',
            fontSize: 'var(--fs-section)',
            fontWeight: 700,
          }}
        >
          Module palette
        </h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
            gap: 10,
          }}
        >
          {moduleKeys.map((key) => {
            const m = MODULES[key];
            return (
              <div
                key={key}
                style={{
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-lg)',
                  padding: 12,
                  background: m.tintVar,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                }}
              >
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 'var(--r-sm)',
                    background: m.colorVar,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flex: 'none',
                  }}
                >
                  <ModuleIcon module={key} size={16} color="#FFFFFF" />
                </span>
                <span style={{ fontSize: 13, fontWeight: 600, color: m.textVar }}>
                  {m.name}
                </span>
              </div>
            );
          })}
        </div>
      </Card>

      <Card>
        <h2
          style={{
            margin: '0 0 12px',
            fontFamily: 'var(--font-heading)',
            fontSize: 'var(--fs-section)',
            fontWeight: 700,
          }}
        >
          Buttons, badges & filter chips
        </h2>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
          <Button variant="primary">Primary action</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="approve">Approve result</Button>
          <Button variant="destructive">Disable or wipe</Button>
          <Button variant="destructive-outline">Reject</Button>
          <Button variant="module" module="tags">
            Queue for re-tagging
          </Button>
          <Button variant="primary" loading>
            Save
          </Button>
          <LinkButton>Edit schedule</LinkButton>
          <LinkButton danger>Revoke</LinkButton>
          <IconButton aria-label="Download sample">
            <UiIcon name="download" size={18} />
          </IconButton>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          <StatusBadge tone="success">Verified</StatusBadge>
          <StatusBadge tone="danger">Missing</StatusBadge>
          <StatusBadge tone="warning">Waiting</StatusBadge>
          <StatusBadge tone="neutral">Not started</StatusBadge>
          <StatusBadge tone="module" module="tags">
            Tag printed
          </StatusBadge>
          <StatusBadge tone="success" dot>
            Online
          </StatusBadge>
          <CountPill value="1,284" tone="danger" />
          <CountPill value="5" tone="warning" />
          <CodeChip>{'{{asset_name}}'}</CodeChip>
          <LiveDot />
        </div>

        <FilterBar resultText="412 match · Laptops in Floor 3, Dubai HQ">
          <FilterChip
            label="Location: Dubai HQ › Floor 3"
            applied
            module="assets"
          />
          <FilterChip label="Category: Laptops" applied module="assets" />
          <FilterChip label="Status" />
          <FilterChip label="Tag state" />
          <FilterChip label="+ Filter" dashed />
          <LinkButton>More filters</LinkButton>
        </FilterBar>
      </Card>

      <Tabs
        ariaLabel="Sample tabs"
        module="assets"
        activeId={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'all', label: 'All assets', count: '1,248,560' },
          { id: 'untagged', label: 'Untagged', count: '179,794' },
          { id: 'missing', label: 'Missing', count: '1,284', countTone: 'warning' },
          { id: 'checked-out', label: 'Checked out', count: '4,912' },
        ]}
        trailing={<LinkButton>+ Save view</LinkButton>}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 'var(--sp-gap-grid)',
        }}
      >
        <DashboardKpiCard
          module="assets"
          label="Total assets"
          value="1,248,560"
          delta="+2,140 this week"
          sparkData={[3, 4, 4, 5, 6, 6, 7, 8, 8, 9]}
        />
        <DashboardKpiCard
          module="devices"
          label="Handhelds online"
          value="14 / 18"
          delta="4 offline"
          deltaGood={false}
          sparkData={[12, 13, 15, 14, 16, 15, 14, 15, 14, 14]}
        />
        <KpiCard
          label="Online"
          value="14"
          subline="Synced in last 5 min"
          dotColor="var(--c-success)"
          valueTone="success"
        />
        <KpiCard
          label="Overdue"
          value="17"
          subline="Requires clearance"
          dotColor="var(--c-danger)"
          valueTone="danger"
        />
      </div>

      <BulkActionBar
        selectedCount={selectedKeys.size}
        totalMatching={412}
        onSelectAllMatching={() => {}}
        actions={[
          { id: 'zpl', label: 'Download ZPL tags', primary: true },
          { id: 'queue', label: 'Queue for tagging' },
          { id: 'edit', label: 'Edit fields' },
        ]}
      />

      <DataTable
        ariaLabel="Sample assets table"
        module="assets"
        columns={columns}
        rows={SAMPLE_ROWS}
        rowKey={(r) => r.code}
        selectable
        selectedKeys={selectedKeys}
        onToggleRow={(key) =>
          setSelectedKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })
        }
        onToggleAll={(checked) =>
          setSelectedKeys(checked ? new Set(SAMPLE_ROWS.map((r) => r.code)) : new Set())
        }
        pagination={{
          page: 1,
          pageSize: 50,
          total: 412,
          onPageChange: () => {},
        }}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 'var(--sp-gap-section)',
        }}
      >
        <Card>
          <h2
            style={{
              margin: '0 0 12px',
              fontFamily: 'var(--font-heading)',
              fontSize: 'var(--fs-card-title)',
              fontWeight: 700,
            }}
          >
            Form controls
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <TextField
              label="Asset name"
              requiredMark
              defaultValue="Dell Latitude 7450"
            />
            <TextField
              label="Work email"
              defaultValue="wrong@company.com"
              error="Email or password is incorrect"
            />
            <SelectField
              label="Category"
              requiredMark
              options={[
                { value: 'it', label: 'IT equipment' },
                { value: 'furniture', label: 'Furniture' },
              ]}
            />
            <SearchInput ariaLabel="Search inside card" placeholder="Search categories" />
            <TextArea label="Reason" requiredMark placeholder="Explain why this change is needed" />
            <ChoiceCard
              name="print-order"
              value="walk"
              checked={choice === 'walk'}
              onChange={setChoice}
              title="Walk order (room, then category)"
              subtitle="Best when tagging room by room with a handheld"
              module="tags"
            />
            <ChoiceCard
              name="print-order"
              value="code"
              checked={choice === 'code'}
              onChange={setChoice}
              title="Asset code"
              subtitle="Sequential AST order"
              module="tags"
            />
            <TypedConfirmInput
              expectedCode="DXB-TA-F03"
              value={confirmCode}
              onChange={setConfirmCode}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Checkbox label="Queue imported assets for tagging" defaultChecked />
              <ToggleSwitch
                checked={toggleOn}
                onChange={setToggleOn}
                ariaLabel="Show widget"
              />
            </div>
          </div>
        </Card>

        <Card>
          <h2
            style={{
              margin: '0 0 12px',
              fontFamily: 'var(--font-heading)',
              fontSize: 'var(--fs-card-title)',
              fontWeight: 700,
            }}
          >
            Side menu, tree & steps
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <SideMenu
              ariaLabel="Masters menu"
              module="masters"
              activeId={sideMenuId}
              onSelect={setSideMenuId}
              items={[
                { id: 'categories', title: 'Categories', description: 'Asset classes & depreciation', count: 18 },
                { id: 'vendors', title: 'Vendors', description: 'Approved suppliers', count: 64 },
              ]}
            />
            <LocationTree
              selectedId={selectedTree}
              onSelect={setSelectedTree}
              defaultExpandedIds={['dxb', 'dxb-ta']}
              nodes={[
                {
                  id: 'dxb',
                  name: 'Dubai HQ',
                  type: 'Branch',
                  count: 342100,
                  children: [
                    {
                      id: 'dxb-ta',
                      name: 'Tower A',
                      type: 'Building',
                      count: 184200,
                      children: [
                        { id: 'dxb-f3', name: 'Floor 3', type: 'Floor', count: 54612 },
                      ],
                    },
                  ],
                },
              ]}
            />
            <StepList
              module="devices"
              steps={[
                { number: 1, title: 'Generate code', description: 'One-time 15-minute enrolment code.' },
                { number: 2, title: 'Scan on Chainway', description: 'Handheld generates its own key pair.' },
              ]}
            />
          </div>
        </Card>
      </div>

      <WizardHeader
        module="assets"
        steps={[
          { number: 1, title: 'Upload file', state: 'done' },
          { number: 2, title: 'Map columns', state: 'done' },
          { number: 3, title: 'Check rows', state: 'current' },
          { number: 4, title: 'Import', state: 'upcoming' },
        ]}
      />

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
          gap: 'var(--sp-gap-section)',
        }}
      >
        <Card>
          <h2 style={{ margin: '0 0 12px', fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Donut & rings
          </h2>
          <DonutChart
            centerValue="79%"
            centerCaption="tagged"
            ariaLabel="Tagging progress donut: 79 percent tagged or verified"
            segments={[
              { name: 'Verified', value: 52, displayValue: '649,251', color: '#16A34A' },
              { name: 'Tagged', value: 27.4, displayValue: '342,105', color: '#0284C7' },
              { name: 'Tag printed', value: 6.2, displayValue: '77,410', color: '#7C3AED' },
              { name: 'Not tagged', value: 14.4, displayValue: '179,794', color: '#D5DCE8' },
            ]}
          />
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginTop: 16 }}>
            <RingProgress
              percent={74}
              color="var(--m-audits)"
              ariaLabel="Audit session 74 percent complete"
            />
            <RingProgress
              percent={99.7}
              label="99.7%"
              sublabel="found"
              size={104}
              strokeWidth={10}
              color="var(--m-audits)"
              ariaLabel="Audit result 99.7 percent found"
            />
            <div style={{ flex: 1 }}>
              <ProgressBar value={72} module="locations" ariaLabel="Location audit coverage" />
            </div>
          </div>
        </Card>

        <Card>
          <h2 style={{ margin: '0 0 12px', fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Bar & forecast line charts
          </h2>
          <BarChart
            ariaLabel="Audit activity stacked bar chart"
            primaryColor="var(--m-audits)"
            secondaryColor="var(--m-missing)"
            maxY={20}
            yTicks={[
              { value: 0, label: '0k' },
              { value: 10, label: '10k' },
              { value: 20, label: '20k' },
            ]}
            data={[
              { label: '29', primary: 17.1, secondary: 0.3 },
              { label: '30', primary: 8.8, secondary: 0.1 },
              { label: '1', primary: 3.9, secondary: 0.1 },
              { label: '2', primary: 18.1, secondary: 0.3 },
              { label: '3', primary: 18.4, secondary: 0.2 },
            ]}
          />
          <ForecastLineChart
            ariaLabel="Asset book value forecast chart"
            maxY={6000}
            points={[
              { label: '2025', value: 5850 },
              { label: '2026', value: 4388, isToday: true },
              { label: '2027', value: 2925, isForecast: true },
              { label: '2028', value: 1463, isForecast: true },
              { label: '2029', value: 0, isForecast: true },
            ]}
          />
        </Card>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <SideDetailPanel
          ariaLabel="Asset preview"
          header={
            <div>
              <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 800, fontSize: 16 }}>
                Dell Latitude 7450
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                AST-000412
              </div>
            </div>
          }
          onClose={() => {}}
          footer={
            <>
              <Button size="sm" variant="secondary">
                Edit
              </Button>
              <Button size="sm" variant="primary" style={{ flex: 1 }}>
                Open full record
              </Button>
            </>
          }
        >
          <DetailGrid
            columns={2}
            fields={[
              { label: 'Category', value: 'IT equipment' },
              { label: 'Cost', value: 'AED 5,850.00' },
              { label: 'Location', value: 'Dubai HQ › Floor 3 › IT Store' },
              { label: 'Custodian', value: 'Ravi Menon' },
            ]}
          />
          <Timeline
            events={[
              { id: '1', color: 'var(--m-audits)', title: 'Verified in Floor 3 audit', meta: '2 days ago · HH-07' },
              { id: '2', color: 'var(--m-tags)', title: 'RFID tag bound on handheld', meta: '12 Jan 2026 · HH-03' },
            ]}
          />
        </SideDetailPanel>

        <ActivityDetailPanel
          eventId="EVT-904812"
          module="locations"
          moduleLabel="Locations"
          title="Location custodian updated"
          isSecurity
          meta={[
            { label: 'When', value: '3 Dec 2026 · 14:12' },
            { label: 'Who', value: 'Company Admin' },
          ]}
          diffs={[
            { field: 'Custodian', before: 'Tariq Hassan', after: 'Ravi Menon' },
          ]}
          relatedTo="/locations"
          relatedLabel="Open Dubai HQ › Floor 3"
        />

        <Card style={{ flex: '1 1 320px' }}>
          <h2 style={{ margin: '0 0 12px', fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            ZPL editor & states
          </h2>
          <ZplCodeEditor value={zpl} onChange={setZpl} />
          <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ErrorBanner message="Could not load recent batches from server." onRetry={() => {}} />
            <TableSkeleton rows={3} columns={4} />
            <EmptyState
              module="missing"
              message="No missing assets match the selected age range."
              action={<Button variant="primary">Reset filters</Button>}
            />
          </div>
        </Card>
      </div>

      <ModalWindow
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        module="locations"
        title="Move location"
        subtitle="DXB-TA-F03 · Floor 3"
        footer={
          <>
            <Button size="footer" variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              size="footer"
              variant="primary"
              disabled={confirmCode !== 'DXB-TA-F03'}
              onClick={() => setModalOpen(false)}
            >
              Move with 54,612 assets
            </Button>
          </>
        }
      >
        <TypedConfirmInput
          expectedCode="DXB-TA-F03"
          value={confirmCode}
          onChange={setConfirmCode}
        />
        <InfoBox tone="amber" title="1 audit is in progress on this floor">
          The move waits until it&apos;s submitted. Codes, tags and history are kept, and every change is logged.
        </InfoBox>
      </ModalWindow>

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Customize widgets"
        subtitle="Show, hide or reorder dashboard widgets."
        footer={
          <>
            <LinkButton onClick={() => setDrawerOpen(false)}>Reset to default</LinkButton>
            <Button variant="primary" onClick={() => setDrawerOpen(false)}>
              Done
            </Button>
          </>
        }
      >
        <InfoBox tone="grey">
          Saved per user. Live scan sessions refresh automatically without reloading the page.
        </InfoBox>
      </Drawer>
    </AppShell>
  );
}
