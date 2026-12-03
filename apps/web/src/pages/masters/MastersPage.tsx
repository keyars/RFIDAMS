import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { MODULES, type ModuleKey } from '../../config/modules';
import { useAuth } from '../../context/AuthContext';
import { useActivity } from '../../context/ActivityContext';
import { toSafeCsvRow } from '../../services/security';

interface MasterListMeta {
  slug: string;
  name: string;
  count: string;
  singular: string;
}

const MASTER_LISTS: MasterListMeta[] = [
  { slug: 'categories', name: 'Categories', count: '18', singular: 'category' },
  { slug: 'sub-categories', name: 'Sub-categories', count: '142', singular: 'sub-category' },
  { slug: 'manufacturers', name: 'Manufacturers', count: '386', singular: 'manufacturer' },
  { slug: 'models', name: 'Models', count: '2,914', singular: 'model' },
  { slug: 'vendors', name: 'Vendors', count: '211', singular: 'vendor' },
  { slug: 'general-ledgers', name: 'General ledgers', count: '24', singular: 'GL account' },
  { slug: 'cost-centres', name: 'Cost centres', count: '37', singular: 'cost centre' },
  { slug: 'employees', name: 'Employees', count: '8,406', singular: 'employee' },
  { slug: 'custom-fields', name: 'Custom fields', count: '96', singular: 'field' },
  { slug: 'lookup-lists', name: 'Lookup lists', count: '6', singular: 'value' },
  { slug: 'tag-types', name: 'Tag types', count: '7', singular: 'tag type' },
];

interface CategoryRow {
  moduleKey: ModuleKey;
  name: string;
  code: string;
  subs: string;
  assets: string;
  tag: string;
  dep: string;
  audit: string;
  defaultGl: string;
  status: 'Active' | 'Inactive';
}

const INITIAL_CATEGORIES: CategoryRow[] = [
  { moduleKey: 'assets', name: 'IT equipment', code: 'IT', subs: '14', assets: '386,200', tag: 'On-metal 50×20', dep: 'Straight-line · 36 mo', audit: '30 days', defaultGl: '1520 · IT Hardware', status: 'Active' },
  { moduleKey: 'masters', name: 'Furniture', code: 'FUR', subs: '22', assets: '298,410', tag: 'Label 70×30', dep: 'Straight-line · 84 mo', audit: '90 days', defaultGl: '1530 · Furniture & Fixtures', status: 'Active' },
  { moduleKey: 'operations', name: 'Machinery', code: 'MAC', subs: '18', assets: '224,120', tag: 'Hard tag', dep: 'Declining · 120 mo', audit: '60 days', defaultGl: '1540 · Plant & Machinery', status: 'Active' },
  { moduleKey: 'locations', name: 'Medical equipment', code: 'MED', subs: '16', assets: '137,340', tag: 'High-temp', dep: 'Straight-line · 60 mo', audit: '30 days', defaultGl: '1550 · Medical Equipment', status: 'Active' },
  { moduleKey: 'reports', name: 'Vehicles', code: 'VEH', subs: '8', assets: '112,370', tag: 'On-metal 70×25', dep: 'Declining · 60 mo', audit: '30 days', defaultGl: '1540 · Plant & Machinery', status: 'Active' },
  { moduleKey: 'devices', name: 'Communication', code: 'COM', subs: '9', assets: '41,880', tag: 'Label 50×20', dep: 'Straight-line · 36 mo', audit: '60 days', defaultGl: '1520 · IT Hardware', status: 'Active' },
  { moduleKey: 'tags', name: 'Tools', code: 'TLS', subs: '21', assets: '28,640', tag: 'Cable-tie', dep: 'None', audit: '14 days', defaultGl: '1540 · Plant & Machinery', status: 'Active' },
  { moduleKey: 'settings', name: 'Office supplies', code: 'OFF', subs: '12', assets: '19,600', tag: 'Label 50×20', dep: 'None', audit: '180 days', defaultGl: '1530 · Furniture & Fixtures', status: 'Active' },
];

interface CustomFieldItem {
  id: string;
  label: string;
  key: string;
  type: string;
  req: boolean;
  mobile: boolean;
  filterable?: boolean;
}

const INITIAL_FIELDS: CustomFieldItem[] = [
  { id: 'f1', label: 'Processor', key: 'processor', type: 'Text', req: false, mobile: false },
  { id: 'f2', label: 'RAM (GB)', key: 'ram_gb', type: 'Number', req: true, mobile: true },
  { id: 'f3', label: 'Operating system', key: 'os', type: 'Dropdown', req: true, mobile: true },
  { id: 'f4', label: 'Warranty card', key: 'warranty_card', type: 'File', req: false, mobile: false },
];

const CHIP_COLORS: Record<string, [string, string]> = {
  Active: ['#E7F6EC', '#126B34'],
  Inactive: ['#EEF1F6', '#3B4A63'],
  Yes: ['#E7F6EC', '#126B34'],
  No: ['#EEF1F6', '#3B4A63'],
  Asset: ['#E6F3FB', '#035C8F'],
  'Accum. depreciation': ['#F1ECFE', '#5B21B6'],
  Expense: ['#FFF0E6', '#9A3A06'],
  Disposal: ['#FDECEC', '#A61B1B'],
  Override: ['#FFF4E0', '#8A4B00'],
  Inherit: ['#EEF1F6', '#3B4A63'],
  Text: ['#EEF1F6', '#3B4A63'],
  Number: ['#EEF1F6', '#3B4A63'],
  Dropdown: ['#EEF1F6', '#3B4A63'],
  Date: ['#EEF1F6', '#3B4A63'],
  File: ['#EEF1F6', '#3B4A63'],
  'Yes / No': ['#EEF1F6', '#3B4A63'],
  'Left company': ['#FDECEC', '#A61B1B'],
};

interface GenericCell {
  v: string;
  s?: string;
  right?: boolean;
  first?: boolean;
  chip?: boolean;
  financial?: boolean;
}

interface GenericCol {
  name: string;
  right?: boolean;
  financial?: boolean;
}

interface GenericFormField {
  label: string;
  v: string;
  kind?: 's' | 't';
  hint?: string;
  full?: boolean;
}

interface GenericMasterSpec {
  cols: GenericCol[];
  rows: { id: string; cells: GenericCell[] }[];
  edit: string;
  form: GenericFormField[];
  note?: string;
}

const GENERIC_MASTERS: Record<string, GenericMasterSpec> = {
  'Sub-categories': {
    cols: [
      { name: 'Sub-category' },
      { name: 'Category' },
      { name: 'Assets', right: true },
      { name: 'Audit every' },
      { name: 'Extra fields', right: true },
    ],
    rows: [
      { id: 'IT-LAP', cells: [{ v: 'Laptops', first: true, s: 'IT-LAP' }, { v: 'IT equipment' }, { v: '142,300', right: true }, { v: 'Override', chip: true }, { v: '2', right: true }] },
      { id: 'IT-DSK', cells: [{ v: 'Desktops', first: true, s: 'IT-DSK' }, { v: 'IT equipment' }, { v: '88,410', right: true }, { v: 'Inherit', chip: true }, { v: '1', right: true }] },
      { id: 'IT-MON', cells: [{ v: 'Monitors', first: true, s: 'IT-MON' }, { v: 'IT equipment' }, { v: '96,120', right: true }, { v: 'Inherit', chip: true }, { v: '0', right: true }] },
      { id: 'FUR-CHR', cells: [{ v: 'Office chairs', first: true, s: 'FUR-CHR' }, { v: 'Furniture' }, { v: '121,880', right: true }, { v: 'Inherit', chip: true }, { v: '0', right: true }] },
      { id: 'FUR-DSK', cells: [{ v: 'Desks', first: true, s: 'FUR-DSK' }, { v: 'Furniture' }, { v: '74,200', right: true }, { v: 'Inherit', chip: true }, { v: '0', right: true }] },
      { id: 'MAC-FRK', cells: [{ v: 'Forklifts', first: true, s: 'MAC-FRK' }, { v: 'Machinery' }, { v: '1,210', right: true }, { v: 'Override', chip: true }, { v: '3', right: true }] },
      { id: 'MED-INF', cells: [{ v: 'Infusion pumps', first: true, s: 'MED-INF' }, { v: 'Medical equipment' }, { v: '4,860', right: true }, { v: 'Override', chip: true }, { v: '4', right: true }] },
    ],
    edit: 'Laptops',
    form: [
      { label: 'Code', v: 'IT-LAP' },
      { label: 'Name', v: 'Laptops' },
      { label: 'Category', v: 'IT equipment', kind: 's' },
      { label: 'Tag type', v: 'Inherit (On-metal 50 × 20)', kind: 's' },
      { label: 'Depreciation', v: 'Inherit (straight-line 36 mo)', kind: 's' },
      { label: 'Audit every', v: '14 days (overrides 30)', kind: 's' },
      { label: 'Maintenance', v: 'Every 6 months', kind: 's', full: true },
    ],
    note: 'Blank settings inherit from the category. Laptops add 2 fields: Screen size and Docking station.',
  },
  Manufacturers: {
    cols: [
      { name: 'Manufacturer' },
      { name: 'Country' },
      { name: 'Models', right: true },
      { name: 'Assets', right: true },
      { name: 'Support' },
    ],
    rows: [
      { id: 'dell', cells: [{ v: 'Dell Technologies', first: true }, { v: 'USA' }, { v: '214', right: true }, { v: '204,880', right: true }, { v: 'support portal' }] },
      { id: 'hp', cells: [{ v: 'HP Inc.', first: true }, { v: 'USA' }, { v: '186', right: true }, { v: '131,402', right: true }, { v: 'support portal' }] },
      { id: 'lenovo', cells: [{ v: 'Lenovo', first: true }, { v: 'China' }, { v: '142', right: true }, { v: '98,330', right: true }, { v: 'support portal' }] },
      { id: 'hm', cells: [{ v: 'Herman Miller', first: true }, { v: 'USA' }, { v: '38', right: true }, { v: '41,200', right: true }, { v: 'local dealer' }] },
      { id: 'toyota', cells: [{ v: 'Toyota Material Handling', first: true }, { v: 'Japan' }, { v: '12', right: true }, { v: '640', right: true }, { v: 'service contract' }] },
      { id: 'siemens', cells: [{ v: 'Siemens Healthineers', first: true }, { v: 'Germany' }, { v: '57', right: true }, { v: '3,912', right: true }, { v: 'service contract' }] },
    ],
    edit: 'Dell Technologies',
    form: [
      { label: 'Name', v: 'Dell Technologies', full: true },
      { label: 'Country', v: 'USA', kind: 's' },
      { label: 'Website', v: 'dell.com' },
      { label: 'Support email', v: 'support contact' },
      { label: 'Support phone', v: '—' },
    ],
  },
  Models: {
    cols: [
      { name: 'Model' },
      { name: 'Manufacturer' },
      { name: 'Sub-category' },
      { name: 'Assets', right: true },
    ],
    rows: [
      { id: 'lat7450', cells: [{ v: 'Latitude 7450', first: true }, { v: 'Dell Technologies' }, { v: 'Laptops' }, { v: '21,404', right: true }] },
      { id: 'lat5440', cells: [{ v: 'Latitude 5440', first: true }, { v: 'Dell Technologies' }, { v: 'Laptops' }, { v: '18,220', right: true }] },
      { id: 'eb840', cells: [{ v: 'EliteBook 840', first: true }, { v: 'HP Inc.' }, { v: 'Laptops' }, { v: '12,906', right: true }] },
      { id: 't14', cells: [{ v: 'ThinkPad T14', first: true }, { v: 'Lenovo' }, { v: 'Laptops' }, { v: '15,881', right: true }] },
      { id: 'aeron', cells: [{ v: 'Aeron Chair', first: true }, { v: 'Herman Miller' }, { v: 'Office chairs' }, { v: '9,300', right: true }] },
    ],
    edit: 'Latitude 7450',
    form: [
      { label: 'Model name', v: 'Latitude 7450', full: true },
      { label: 'Manufacturer', v: 'Dell Technologies', kind: 's' },
      { label: 'Sub-category', v: 'Laptops', kind: 's' },
      { label: 'Specs (optional)', v: '14", Core Ultra 7', full: true },
    ],
  },
  Vendors: {
    cols: [
      { name: 'Vendor' },
      { name: 'Tax number' },
      { name: 'Payment terms' },
      { name: 'Assets supplied', right: true },
      { name: 'Status' },
    ],
    rows: [
      { id: 'V-0012', cells: [{ v: 'Gulf IT Supplies LLC', first: true, s: 'V-0012' }, { v: '100xxxxxxxx0003' }, { v: 'Net 30' }, { v: '142,860', right: true }, { v: 'Active', chip: true }] },
      { id: 'V-0031', cells: [{ v: 'Emirates Office Furniture Co.', first: true, s: 'V-0031' }, { v: '100xxxxxxxx0007' }, { v: 'Net 45' }, { v: '96,212', right: true }, { v: 'Active', chip: true }] },
      { id: 'V-0044', cells: [{ v: 'Al Noor Medical Trading', first: true, s: 'V-0044' }, { v: '100xxxxxxxx0011' }, { v: 'Net 60' }, { v: '12,486', right: true }, { v: 'Active', chip: true }] },
      { id: 'V-0058', cells: [{ v: 'Desert Machinery Rentals', first: true, s: 'V-0058' }, { v: '100xxxxxxxx0019' }, { v: 'Net 30' }, { v: '1,804', right: true }, { v: 'Inactive', chip: true }] },
    ],
    edit: 'Gulf IT Supplies LLC',
    form: [
      { label: 'Code', v: 'V-0012' },
      { label: 'Name', v: 'Gulf IT Supplies LLC' },
      { label: 'Contact person', v: 'Sales desk' },
      { label: 'Email', v: 'orders contact' },
      { label: 'Tax number', v: '100xxxxxxxx0003' },
      { label: 'Payment terms', v: 'Net 30', kind: 's' },
      { label: 'Trade licence (PDF)', v: 'licence-2026.pdf', hint: 'Scanned for malware on upload', full: true },
    ],
  },
  'General ledgers': {
    cols: [
      { name: 'GL code' },
      { name: 'Name' },
      { name: 'Type' },
      { name: 'Categories' },
      { name: 'Book value', right: true, financial: true },
    ],
    rows: [
      { id: '1520', cells: [{ v: '1520', first: true }, { v: 'IT Hardware' }, { v: 'Asset', chip: true }, { v: 'IT equipment, Communication' }, { v: 'AED 412.6M', right: true, financial: true }] },
      { id: '1530', cells: [{ v: '1530', first: true }, { v: 'Furniture & Fixtures' }, { v: 'Asset', chip: true }, { v: 'Furniture, Office supplies' }, { v: 'AED 188.2M', right: true, financial: true }] },
      { id: '1540', cells: [{ v: '1540', first: true }, { v: 'Plant & Machinery' }, { v: 'Asset', chip: true }, { v: 'Machinery, Tools' }, { v: 'AED 266.9M', right: true, financial: true }] },
      { id: '1550', cells: [{ v: '1550', first: true }, { v: 'Medical Equipment' }, { v: 'Asset', chip: true }, { v: 'Medical equipment' }, { v: 'AED 141.0M', right: true, financial: true }] },
      { id: '1590', cells: [{ v: '1590', first: true }, { v: 'Accumulated Depreciation' }, { v: 'Accum. depreciation', chip: true }, { v: 'All' }, { v: '—', right: true, financial: true }] },
      { id: '6100', cells: [{ v: '6100', first: true }, { v: 'Depreciation Expense' }, { v: 'Expense', chip: true }, { v: 'All' }, { v: '—', right: true, financial: true }] },
      { id: '6900', cells: [{ v: '6900', first: true }, { v: 'Loss on Disposal' }, { v: 'Disposal', chip: true }, { v: 'All' }, { v: '—', right: true, financial: true }] },
    ],
    edit: '1520 · IT Hardware',
    form: [
      { label: 'GL code', v: '1520' },
      { label: 'Name', v: 'IT Hardware' },
      { label: 'Type', v: 'Asset', kind: 's' },
      { label: 'ERP account reference', v: 'ERP-1520-00' },
    ],
    note: 'Book values are shown only to finance roles.',
  },
  'Cost centres': {
    cols: [
      { name: 'Code' },
      { name: 'Name' },
      { name: 'Branch' },
      { name: 'Assets', right: true },
    ],
    rows: [
      { id: 'CC-FIN', cells: [{ v: 'CC-FIN', first: true }, { v: 'Finance' }, { v: 'Dubai HQ' }, { v: '18,240', right: true }] },
      { id: 'CC-IT', cells: [{ v: 'CC-IT', first: true }, { v: 'Information Technology' }, { v: 'All branches' }, { v: '210,400', right: true }] },
      { id: 'CC-OPS', cells: [{ v: 'CC-OPS', first: true }, { v: 'Operations' }, { v: 'Sharjah DC' }, { v: '96,112', right: true }] },
      { id: 'CC-MED', cells: [{ v: 'CC-MED', first: true }, { v: 'Clinic' }, { v: 'Al Ain' }, { v: '4,860', right: true }] },
    ],
    edit: 'CC-FIN · Finance',
    form: [
      { label: 'Code', v: 'CC-FIN' },
      { label: 'Name', v: 'Finance' },
      { label: 'Branch', v: 'Dubai HQ', kind: 's', full: true },
    ],
  },
  Employees: {
    cols: [
      { name: 'Employee' },
      { name: 'Department' },
      { name: 'Badge' },
      { name: 'Assets held', right: true },
      { name: 'Status' },
    ],
    rows: [
      { id: 'EMP-2207', cells: [{ v: 'EMP-2207', first: true, s: 'Finance staff member' }, { v: 'Finance · Dubai HQ' }, { v: 'Barcode set' }, { v: '3', right: true }, { v: 'Active', chip: true }] },
      { id: 'EMP-2311', cells: [{ v: 'EMP-2311', first: true, s: 'Finance staff member' }, { v: 'Finance · Dubai HQ' }, { v: 'Barcode set' }, { v: '2', right: true }, { v: 'Active', chip: true }] },
      { id: 'EMP-1044', cells: [{ v: 'EMP-1044', first: true, s: 'Facilities team lead' }, { v: 'Facilities · Dubai HQ' }, { v: 'RFID set' }, { v: '14', right: true }, { v: 'Active', chip: true }] },
      { id: 'EMP-0988', cells: [{ v: 'EMP-0988', first: true, s: 'Site engineer' }, { v: 'Operations · Fujairah' }, { v: 'Not set' }, { v: '6', right: true }, { v: 'Left company', chip: true }] },
    ],
    edit: 'EMP-2207',
    form: [
      { label: 'Employee code', v: 'EMP-2207' },
      { label: 'Full name', v: 'As in HR system' },
      { label: 'Department', v: 'Finance · Dubai HQ', kind: 's' },
      { label: 'Work email', v: 'work email' },
      { label: 'Phone', v: '—' },
      { label: 'Badge value', v: 'Scan on handheld or type', hint: 'Used to check out assets by scanning the badge' },
    ],
    note: 'Employees hold assets; they are not system users. When someone leaves, the clearance report lists what they still hold.',
  },
  'Custom fields': {
    cols: [
      { name: 'Field' },
      { name: 'Applies to' },
      { name: 'Type' },
      { name: 'Required' },
      { name: 'On handheld' },
    ],
    rows: [
      { id: 'ram_gb', cells: [{ v: 'RAM (GB)', first: true, s: 'ram_gb' }, { v: 'IT equipment' }, { v: 'Number', chip: true }, { v: 'Yes', chip: true }, { v: 'Yes', chip: true }] },
      { id: 'os', cells: [{ v: 'Operating system', first: true, s: 'os' }, { v: 'IT equipment' }, { v: 'Dropdown', chip: true }, { v: 'Yes', chip: true }, { v: 'Yes', chip: true }] },
      { id: 'screen_in', cells: [{ v: 'Screen size', first: true, s: 'screen_in' }, { v: 'IT › Laptops' }, { v: 'Number', chip: true }, { v: 'No', chip: true }, { v: 'No', chip: true }] },
      { id: 'calib_due', cells: [{ v: 'Calibration due', first: true, s: 'calib_due' }, { v: 'Medical equipment' }, { v: 'Date', chip: true }, { v: 'Yes', chip: true }, { v: 'Yes', chip: true }] },
      { id: 'plate_no', cells: [{ v: 'Plate number', first: true, s: 'plate_no' }, { v: 'Vehicles' }, { v: 'Text', chip: true }, { v: 'Yes', chip: true }, { v: 'Yes', chip: true }] },
    ],
    edit: 'RAM (GB)',
    form: [
      { label: 'Label', v: 'RAM (GB)' },
      { label: 'Key', v: 'ram_gb' },
      { label: 'Type', v: 'Number', kind: 's' },
      { label: 'Applies to', v: 'IT equipment', kind: 's' },
    ],
    note: 'Use "+ Add field" for the full field editor.',
  },
  'Lookup lists': {
    cols: [
      { name: 'List' },
      { name: 'Values' },
      { name: 'Used in' },
    ],
    rows: [
      { id: 'asset_status', cells: [{ v: 'Asset status', first: true }, { v: 'In use, In store, Checked out, In transit, Under maintenance, Missing, Disposed, Written off' }, { v: 'Assets, audits' }] },
      { id: 'condition', cells: [{ v: 'Condition', first: true }, { v: 'New, Good, Fair, Poor, Damaged' }, { v: 'Assets' }] },
      { id: 'disposal_reason', cells: [{ v: 'Disposal reason', first: true }, { v: 'Beyond repair, Obsolete, Lost, Sold, Donated' }, { v: 'Disposals' }] },
      { id: 'missing_reason', cells: [{ v: 'Missing reason', first: true }, { v: 'Not found in audit, Stolen, Unknown' }, { v: 'Missing workbench' }] },
      { id: 'move_reason', cells: [{ v: 'Move reason', first: true }, { v: 'Relocation, Returned to store, Repair, Correction' }, { v: 'Moves' }] },
    ],
    edit: 'Asset status',
    form: [
      { label: 'List', v: 'Asset status', kind: 's', full: true },
      { label: 'Add value', v: '', hint: 'System values (In use, Missing, Disposed…) can be renamed but not removed', full: true },
    ],
  },
  'Tag types': {
    cols: [
      { name: 'Tag type' },
      { name: 'Size' },
      { name: 'Surface' },
      { name: 'ZPL template' },
      { name: 'Assets', right: true },
    ],
    rows: [
      { id: 'TT-OM50', cells: [{ v: 'On-metal', first: true, s: 'TT-OM50' }, { v: '50 × 20 mm' }, { v: 'Metal' }, { v: 'v3 · encodes EPC' }, { v: '412,060', right: true }] },
      { id: 'TT-LB70', cells: [{ v: 'Label', first: true, s: 'TT-LB70' }, { v: '70 × 30 mm' }, { v: 'Paper / plastic' }, { v: 'v2 · encodes EPC' }, { v: '486,330', right: true }] },
      { id: 'TT-HT86', cells: [{ v: 'Hard tag', first: true, s: 'TT-HT86' }, { v: '86 × 54 mm' }, { v: 'Any, screw-mount' }, { v: 'v1 · barcode + QR' }, { v: '224,120', right: true }] },
      { id: 'TT-CT120', cells: [{ v: 'Cable-tie', first: true, s: 'TT-CT120' }, { v: '120 × 12 mm' }, { v: 'Cables, tools' }, { v: 'v1 · encodes EPC' }, { v: '28,640', right: true }] },
      { id: 'TT-HTMP', cells: [{ v: 'High-temp', first: true, s: 'TT-HTMP' }, { v: '40 × 15 mm' }, { v: 'Autoclave items' }, { v: 'v1 · encodes EPC' }, { v: '9,420', right: true }] },
    ],
    edit: 'On-metal 50 × 20',
    form: [
      { label: 'Code', v: 'TT-OM50' },
      { label: 'Name', v: 'On-metal' },
      { label: 'Size', v: '50 × 20 mm' },
      { label: 'Surface', v: 'Metal', kind: 's' },
      { label: 'Chip', v: 'UHF Gen2, 96-bit EPC' },
      { label: 'ZPL template', v: 'On-metal 50 × 20 · v3', kind: 's' },
    ],
    note: 'Edit the label layout in Tags & Printing › ZPL templates.',
  },
};

type ModalKind = null | 'field' | 'fieldEdit' | 'import';

const FIELD_TYPES = ['Text', 'Number', 'Date', 'Dropdown', 'Yes / No', 'File'] as const;

export function MastersPage() {
  const { list } = useParams<{ list?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const activeMeta = useMemo(
    () => MASTER_LISTS.find((m) => m.slug === list) ?? MASTER_LISTS[0],
    [list]
  );

  const [categories, setCategories] = useState<CategoryRow[]>(INITIAL_CATEGORIES);
  const [selectedCatCode, setSelectedCatCode] = useState<string>('IT');
  const [selectedGenericIndex, setSelectedGenericIndex] = useState<number>(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'Active' | 'All'>('Active');
  const [editPanelOpen, setEditPanelOpen] = useState(true);
  const [fields, setFields] = useState<CustomFieldItem[]>(INITIAL_FIELDS);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Modal state
  const [modal, setModal] = useState<ModalKind>(null);
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldKey, setFieldKey] = useState('screen_size');
  const [fieldType, setFieldType] = useState<string>('Dropdown');
  const [dropdownOptions, setDropdownOptions] = useState<string[]>([
    'Windows 11 Pro',
    'Windows 10 Pro',
    'macOS',
    'Ubuntu',
  ]);
  const [newOptText, setNewOptText] = useState('');
  const [reqToggle, setReqToggle] = useState(true);
  const [mobToggle, setMobToggle] = useState(true);
  const [filtToggle, setFiltToggle] = useState(false);

  const selectedCat = useMemo(
    () => categories.find((c) => c.code === selectedCatCode) ?? categories[0],
    [categories, selectedCatCode]
  );

  const [catCodeInput, setCatCodeInput] = useState(selectedCat.code);
  const [catNameInput, setCatNameInput] = useState(selectedCat.name);
  const [catTagInput, setCatTagInput] = useState(selectedCat.tag);
  const [catGlInput, setCatGlInput] = useState(selectedCat.defaultGl);
  const [catDepInput, setCatDepInput] = useState('Straight-line · 36 months');
  const [catAuditInput, setCatAuditInput] = useState(selectedCat.audit);

  const selectCategory = (c: CategoryRow) => {
    setSelectedCatCode(c.code);
    setCatCodeInput(c.code);
    setCatNameInput(c.name);
    setCatTagInput(c.tag);
    setCatGlInput(c.defaultGl);
    setCatDepInput(c.dep.replace('mo', 'months'));
    setCatAuditInput(c.audit);
    setEditPanelOpen(true);
  };

  const filteredCats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return categories.filter((c) => {
      if (statusFilter === 'Active' && c.status !== 'Active') return false;
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q);
    });
  }, [categories, search, statusFilter]);

  const genericSpec = GENERIC_MASTERS[activeMeta.name];
  const canViewFinancial = hasPermission('view_financial');

  const visibleGenericCols = useMemo(() => {
    if (!genericSpec) return [];
    return genericSpec.cols.filter((c) => !c.financial || canViewFinancial);
  }, [genericSpec, canViewFinancial]);

  const filteredGenericRows = useMemo(() => {
    if (!genericSpec) return [];
    const q = search.trim().toLowerCase();
    return genericSpec.rows
      .filter((r) => !q || r.cells.some((c) => c.v.toLowerCase().includes(q) || (c.s && c.s.toLowerCase().includes(q))))
      .map((r) => ({
        ...r,
        cells: r.cells.filter((c) => !c.financial || canViewFinancial),
      }));
  }, [genericSpec, search, canViewFinancial]);

  const openAddField = () => {
    setFieldLabel('');
    setFieldKey('screen_size');
    setFieldType('Dropdown');
    setReqToggle(true);
    setMobToggle(true);
    setFiltToggle(false);
    setModal('field');
  };

  const openEditField = (f: CustomFieldItem) => {
    setFieldLabel(f.label);
    setFieldKey(f.key);
    setFieldType(f.type);
    setReqToggle(f.req);
    setMobToggle(f.mobile);
    setFiltToggle(!!f.filterable);
    setModal('fieldEdit');
  };

  const handleExport = () => {
    const rows: string[] = [];
    if (activeMeta.name === 'Categories') {
      rows.push(toSafeCsvRow(['Code', 'Category', 'Sub-cats', 'Assets', 'Default tag', 'Depreciation', 'Audit every']));
      for (const c of filteredCats) {
        rows.push(toSafeCsvRow([c.code, c.name, c.subs, c.assets, c.tag, c.dep, c.audit]));
      }
    } else if (genericSpec) {
      rows.push(toSafeCsvRow(visibleGenericCols.map((c) => c.name)));
      for (const r of filteredGenericRows) {
        rows.push(toSafeCsvRow(r.cells.map((c) => c.v)));
      }
    }
    recordActivity({
      who: 'Company Admin',
      module: 'masters',
      summary: `Exported ${activeMeta.name} (${rows.length - 1} rows)`,
      from: 'Web admin',
      relatedPath: `/masters/${activeMeta.slug}`,
      relatedLabel: activeMeta.name,
    });
    setFeedback(`Exported ${activeMeta.name} CSV with formula-injection protection.`);
  };

  const handleSaveCategory = () => {
    setCategories((prev) =>
      prev.map((c) =>
        c.code === selectedCat.code
          ? { ...c, code: catCodeInput, name: catNameInput, tag: catTagInput, defaultGl: catGlInput, audit: catAuditInput }
          : c
      )
    );
    setSelectedCatCode(catCodeInput);
    recordActivity({
      who: 'Company Admin',
      module: 'masters',
      summary: `Updated category ${catNameInput}`,
      from: 'Web admin',
      relatedPath: '/masters/categories',
      relatedLabel: catNameInput,
    });
    setFeedback(`Saved changes to ${catNameInput}.`);
  };

  const handleDeactivateCategory = () => {
    recordActivity({
      who: 'Company Admin',
      module: 'masters',
      summary: `Deactivated category ${selectedCat.name} (retained for ${selectedCat.assets} existing assets)`,
      from: 'Web admin',
      relatedPath: '/masters/categories',
      relatedLabel: selectedCat.name,
    });
    setFeedback(`${selectedCat.name} marked inactive. Existing ${selectedCat.assets} assets keep their history.`);
  };

  const handleModalSubmit = () => {
    if (modal === 'field' || modal === 'fieldEdit') {
      const label = fieldLabel.trim() || 'Screen size';
      const key = fieldKey.trim() || 'screen_size';
      if (modal === 'field') {
        setFields((prev) => [
          ...prev,
          { id: `f-${Date.now()}`, label, key, type: fieldType, req: reqToggle, mobile: mobToggle, filterable: filtToggle },
        ]);
        recordActivity({ who: 'Company Admin', module: 'masters', summary: `Added custom field ${label}`, from: 'Web admin', relatedPath: '/masters/categories', relatedLabel: selectedCat.name });
      } else {
        setFields((prev) =>
          prev.map((f) => (f.key === key ? { ...f, label, type: fieldType, req: reqToggle, mobile: mobToggle, filterable: filtToggle } : f))
        );
        recordActivity({ who: 'Company Admin', module: 'masters', summary: `Updated custom field ${label}`, from: 'Web admin', relatedPath: '/masters/categories', relatedLabel: selectedCat.name });
      }
      setFeedback(`Saved custom field "${label}".`);
    } else if (modal === 'import') {
      recordActivity({ who: 'Company Admin', module: 'masters', summary: `Imported ${activeMeta.name.toLowerCase()} (318 new, 41 updated)`, from: 'Web admin', relatedPath: `/masters/${activeMeta.slug}`, relatedLabel: activeMeta.name });
      setFeedback(`Imported 318 new and 41 updated ${activeMeta.name.toLowerCase()} (4 error rows skipped).`);
    }
    setModal(null);
  };

  const isCategories = activeMeta.name === 'Categories';

  const modalTitle =
    modal === 'field'
      ? 'Add custom field'
      : modal === 'fieldEdit'
      ? 'Edit field: RAM (GB)'
      : `Import ${activeMeta.name.toLowerCase()}`;

  const modalSub =
    modal === 'field'
      ? `${selectedCat.name} · applies to all its sub-categories`
      : modal === 'fieldEdit'
      ? selectedCat.name
      : 'From Excel or CSV · checked before anything is saved';

  const modalBtn =
    modal === 'field' ? 'Add field' : modal === 'fieldEdit' ? 'Save field' : 'Import';

  const modalIconPath =
    modal === 'field'
      ? 'M12 5v14M5 12h14'
      : modal === 'fieldEdit'
      ? 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4'
      : 'M12 3v12M7 10l5 5 5-5M4 20h16';

  return (
    <AppShell activeModule="masters">
      <PageHeader
        module="masters"
        breadcrumbs={[{ label: 'Register' }, { label: 'Masters' }]}
        title="Masters"
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              onClick={handleExport}
              style={{
                height: 40,
                padding: '0 14px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Export
            </button>
            <button
              type="button"
              onClick={() => setModal('import')}
              style={{
                height: 40,
                padding: '0 14px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Import
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeMeta.name === 'Custom fields') {
                  openAddField();
                } else {
                  setEditPanelOpen(true);
                  setFeedback(`Ready to add a new ${activeMeta.singular}.`);
                }
              }}
              style={{
                height: 40,
                padding: '0 16px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              + Add {activeMeta.singular}
            </button>
          </div>
        }
      />

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#FCF6E6',
            color: '#855A02',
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
            style={{ border: 0, background: 'transparent', color: '#855A02', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load master lists. The reference data service did not respond."
          onRetry={() => navigate('/masters/categories')}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr 340px', gap: 16 }}>
          <CardSkeleton lines={10} />
          <CardSkeleton lines={8} />
          <CardSkeleton lines={8} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
          {/* Left Master lists menu */}
          <nav
            aria-label="Master lists"
            style={{
              flex: '1 1 238px',
              maxWidth: 278,
              minWidth: 0,
              background: '#FFFFFF',
              border: '1px solid #E3E8F0',
              borderRadius: 14,
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            {MASTER_LISTS.map((m) => {
              const cur = m.slug === activeMeta.slug;
              return (
                <button
                  key={m.slug}
                  type="button"
                  aria-current={cur ? 'page' : undefined}
                  onClick={() => {
                    setSearch('');
                    setSelectedGenericIndex(0);
                    setEditPanelOpen(true);
                    navigate(`/masters/${m.slug}`);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '9px 10px',
                    border: 0,
                    borderRadius: 9,
                    background: cur ? '#FCF6E6' : 'transparent',
                    color: cur ? '#855A02' : '#33415C',
                    font: `${cur ? 600 : 500} 13px Inter, sans-serif`,
                    textAlign: 'left',
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ flex: 1 }}>{m.name}</span>
                  <span
                    style={{
                      fontSize: 12,
                      color: cur ? '#855A02' : '#8E9BB8',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {m.count}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* Categories view */}
          {isCategories && (
            <>
              <section
                aria-label="Categories"
                style={{
                  flex: '999 1 522px',
                  minWidth: 0,
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                    borderBottom: '1px solid #EEF1F6',
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      flex: 1,
                      fontFamily: "'Plus Jakarta Sans', sans-serif",
                      fontSize: 17,
                      fontWeight: 700,
                    }}
                  >
                    Categories{' '}
                    <span style={{ fontSize: 13, fontWeight: 500, color: '#6B7A95' }}>
                      · 18 active
                    </span>
                  </h2>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      height: 36,
                      padding: '0 10px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      color: '#4A5A78',
                      flex: '0 1 240px',
                    }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
                    </svg>
                    <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>
                      Search categories
                    </span>
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search categories"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        border: 0,
                        outline: 0,
                        font: '400 13px Inter, sans-serif',
                        background: 'transparent',
                        color: '#0B1B3F',
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setStatusFilter((s) => (s === 'Active' ? 'All' : 'Active'))}
                    style={{
                      height: 36,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '500 13px Inter, sans-serif',
                      color: '#33415C',
                      cursor: 'pointer',
                    }}
                  >
                    {statusFilter} ▾
                  </button>
                </div>

                {filteredCats.length === 0 ? (
                  <div style={{ padding: 24 }}>
                    <EmptyState
                      module="masters"
                      message="No matching categories. Clear your search filter to see all active categories."
                      action={
                        <button
                          type="button"
                          onClick={() => setSearch('')}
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
                          Clear search
                        </button>
                      }
                    />
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Category</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Sub-cats</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Default tag</th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Depreciation</th>
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Audit every</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredCats.map((c) => {
                          const m = MODULES[c.moduleKey];
                          const sel = c.code === selectedCat.code;
                          return (
                            <tr
                              key={c.code}
                              onClick={() => selectCategory(c)}
                              style={{
                                borderTop: '1px solid #EEF1F6',
                                background: sel ? '#FFFBF0' : '#FFFFFF',
                                cursor: 'pointer',
                              }}
                            >
                              <td style={{ padding: '10px 16px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                  <span
                                    style={{
                                      width: 30,
                                      height: 30,
                                      borderRadius: 8,
                                      background: m.tintVar,
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      flex: 'none',
                                    }}
                                  >
                                    <svg
                                      width="16"
                                      height="16"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke={m.colorVar}
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      aria-hidden="true"
                                    >
                                      <path d={m.iconPath} />
                                    </svg>
                                  </span>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                    <a
                                      href={`#${c.code}`}
                                      onClick={(e) => {
                                        e.preventDefault();
                                        selectCategory(c);
                                      }}
                                      style={{ fontWeight: 600, color: '#0B1B3F', textDecoration: 'none' }}
                                    >
                                      {c.name}
                                    </a>
                                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{c.code}</span>
                                  </div>
                                </div>
                              </td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {c.subs}
                              </td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {c.assets}
                              </td>
                              <td style={{ padding: '10px 12px', color: '#33415C' }}>{c.tag}</td>
                              <td style={{ padding: '10px 12px', color: '#33415C' }}>{c.dep}</td>
                              <td style={{ padding: '10px 16px', color: '#33415C' }}>{c.audit}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {editPanelOpen && (
                <aside
                  aria-label="Edit category"
                  style={{
                    flex: '1 1 342px',
                    minWidth: 0,
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <div
                    style={{
                      padding: 16,
                      borderBottom: '1px solid #EEF1F6',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#855A02' }}>Edit category</span>
                      <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                        {selectedCat.name}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label="Close"
                      onClick={() => setEditPanelOpen(false)}
                      style={{
                        width: 32,
                        height: 32,
                        border: 0,
                        borderRadius: 8,
                        background: '#F3F5F9',
                        fontSize: 16,
                        color: '#4A5A78',
                        cursor: 'pointer',
                      }}
                    >
                      ×
                    </button>
                  </div>

                  <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Code
                        <input
                          type="text"
                          value={catCodeInput}
                          onChange={(e) => setCatCodeInput(e.target.value)}
                          style={{
                            height: 38,
                            padding: '0 10px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            font: '400 13px Inter, sans-serif',
                            color: '#0B1B3F',
                          }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Name
                        <input
                          type="text"
                          value={catNameInput}
                          onChange={(e) => setCatNameInput(e.target.value)}
                          style={{
                            height: 38,
                            padding: '0 10px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            font: '400 13px Inter, sans-serif',
                            color: '#0B1B3F',
                          }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Default tag type
                        <select
                          value={catTagInput}
                          onChange={(e) => setCatTagInput(e.target.value)}
                          style={{
                            height: 38,
                            padding: '0 8px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            font: '400 13px Inter, sans-serif',
                            color: '#0B1B3F',
                            background: '#FFFFFF',
                          }}
                        >
                          <option value="On-metal 50×20">On-metal 50×20</option>
                          <option value="Label 70×30">Label 70×30</option>
                          <option value="Hard tag">Hard tag</option>
                          <option value="High-temp">High-temp</option>
                          <option value="Cable-tie">Cable-tie</option>
                        </select>
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Default GL
                        <select
                          value={catGlInput}
                          onChange={(e) => setCatGlInput(e.target.value)}
                          style={{
                            height: 38,
                            padding: '0 8px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            font: '400 13px Inter, sans-serif',
                            color: '#0B1B3F',
                            background: '#FFFFFF',
                          }}
                        >
                          <option value="1520 · IT Hardware">1520 · IT Hardware</option>
                          <option value="1530 · Furniture & Fixtures">1530 · Furniture & Fixtures</option>
                          <option value="1540 · Plant & Machinery">1540 · Plant & Machinery</option>
                          <option value="1550 · Medical Equipment">1550 · Medical Equipment</option>
                        </select>
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Depreciation
                        <select
                          value={catDepInput}
                          onChange={(e) => setCatDepInput(e.target.value)}
                          style={{
                            height: 38,
                            padding: '0 8px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            font: '400 13px Inter, sans-serif',
                            color: '#0B1B3F',
                            background: '#FFFFFF',
                          }}
                        >
                          <option value="Straight-line · 36 months">Straight-line · 36 months</option>
                          <option value="Straight-line · 60 months">Straight-line · 60 months</option>
                          <option value="Straight-line · 84 months">Straight-line · 84 months</option>
                          <option value="Declining · 120 months">Declining · 120 months</option>
                          <option value="None">None</option>
                        </select>
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
                        Audit every
                        <select
                          value={catAuditInput}
                          onChange={(e) => setCatAuditInput(e.target.value)}
                          style={{
                            height: 38,
                            padding: '0 8px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            font: '400 13px Inter, sans-serif',
                            color: '#0B1B3F',
                            background: '#FFFFFF',
                          }}
                        >
                          <option value="14 days">14 days</option>
                          <option value="30 days">30 days</option>
                          <option value="60 days">60 days</option>
                          <option value="90 days">90 days</option>
                          <option value="180 days">180 days</option>
                        </select>
                      </label>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 13, fontWeight: 700 }}>Custom fields</span>
                        <button
                          type="button"
                          onClick={openAddField}
                          style={{
                            height: 30,
                            padding: '0 10px',
                            border: 0,
                            borderRadius: 8,
                            background: '#FCF6E6',
                            font: '600 12px Inter, sans-serif',
                            color: '#855A02',
                            cursor: 'pointer',
                          }}
                        >
                          + Add field
                        </button>
                      </div>
                      <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                        Every {selectedCat.name} asset gets these fields. Sub-categories can add more.
                      </p>
                      {fields.map((f) => (
                        <div
                          key={f.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: 10,
                            border: '1px solid #EEF1F6',
                            borderRadius: 10,
                          }}
                        >
                          <span aria-hidden="true" style={{ color: '#B4BED0', fontSize: 14 }}>
                            ⋮⋮
                          </span>
                          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                            <span style={{ fontSize: 13, fontWeight: 600 }}>{f.label}</span>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <span
                                style={{
                                  padding: '1px 7px',
                                  borderRadius: 999,
                                  background: '#EEF1F6',
                                  color: '#3B4A63',
                                  fontSize: 11,
                                  fontWeight: 600,
                                }}
                              >
                                {f.type}
                              </span>
                              {f.req && (
                                <span
                                  style={{
                                    padding: '1px 7px',
                                    borderRadius: 999,
                                    background: '#FDECEC',
                                    color: '#A61B1B',
                                    fontSize: 11,
                                    fontWeight: 600,
                                  }}
                                >
                                  Required
                                </span>
                              )}
                              {f.mobile && (
                                <span
                                  style={{
                                    padding: '1px 7px',
                                    borderRadius: 999,
                                    background: '#EEEDFB',
                                    color: '#3730A3',
                                    fontSize: 11,
                                    fontWeight: 600,
                                  }}
                                >
                                  On handheld
                                </span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label={`Edit ${f.label}`}
                            onClick={() => openEditField(f)}
                            style={{
                              width: 30,
                              height: 30,
                              border: 0,
                              borderRadius: 8,
                              background: '#F3F5F9',
                              color: '#4A5A78',
                              fontSize: 13,
                              cursor: 'pointer',
                            }}
                          >
                            ✎
                          </button>
                        </div>
                      ))}
                    </div>

                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        onClick={handleDeactivateCategory}
                        style={{
                          height: 40,
                          padding: '0 14px',
                          border: '1px solid #F3C1C1',
                          borderRadius: 10,
                          background: '#FFFFFF',
                          font: '600 13px Inter, sans-serif',
                          color: '#A61B1B',
                          cursor: 'pointer',
                        }}
                      >
                        Deactivate
                      </button>
                      <span style={{ flex: 1 }} />
                      <button
                        type="button"
                        onClick={() => selectCategory(selectedCat)}
                        style={{
                          height: 40,
                          padding: '0 14px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 10,
                          background: '#FFFFFF',
                          font: '600 13px Inter, sans-serif',
                          color: '#0B1B3F',
                          cursor: 'pointer',
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveCategory}
                        style={{
                          height: 40,
                          padding: '0 16px',
                          border: 0,
                          borderRadius: 10,
                          background: '#1F5EFF',
                          font: '600 13px Inter, sans-serif',
                          color: '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        Save
                      </button>
                    </div>
                    <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                      Used by {selectedCat.assets} assets, so it can be deactivated but never deleted.
                    </p>
                  </div>
                </aside>
              )}
            </>
          )}

          {/* Generic master lists view */}
          {!isCategories && genericSpec && (
            <>
              <section
                aria-label={activeMeta.name}
                style={{
                  flex: '999 1 522px',
                  minWidth: 0,
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                    borderBottom: '1px solid #EEF1F6',
                  }}
                >
                  <h2
                    style={{
                      margin: 0,
                      flex: 1,
                      fontFamily: "'Plus Jakarta Sans', sans-serif",
                      fontSize: 17,
                      fontWeight: 700,
                    }}
                  >
                    {activeMeta.name}{' '}
                    <span style={{ fontSize: 13, fontWeight: 500, color: '#6B7A95' }}>
                      · {activeMeta.count} active
                    </span>
                  </h2>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      height: 36,
                      padding: '0 10px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      color: '#4A5A78',
                      flex: '0 1 240px',
                    }}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
                    </svg>
                    <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>Search</span>
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={`Search ${activeMeta.name.toLowerCase()}`}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        border: 0,
                        outline: 0,
                        font: '400 13px Inter, sans-serif',
                        background: 'transparent',
                        color: '#0B1B3F',
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setStatusFilter((s) => (s === 'Active' ? 'All' : 'Active'))}
                    style={{
                      height: 36,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '500 13px Inter, sans-serif',
                      color: '#33415C',
                      cursor: 'pointer',
                    }}
                  >
                    {statusFilter} ▾
                  </button>
                </div>

                {filteredGenericRows.length === 0 ? (
                  <div style={{ padding: 24 }}>
                    <EmptyState
                      module="masters"
                      message={`No matching ${activeMeta.name.toLowerCase()}. Clear your search to view all records in this list.`}
                      action={
                        <button
                          type="button"
                          onClick={() => setSearch('')}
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
                          Clear search
                        </button>
                      }
                    />
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', minWidth: 620, borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                          {visibleGenericCols.map((c) => (
                            <th
                              key={c.name}
                              style={{
                                padding: '10px 14px',
                                fontSize: 12,
                                fontWeight: 600,
                                textAlign: c.right ? 'right' : 'left',
                              }}
                            >
                              {c.name}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredGenericRows.map((row, idx) => (
                          <tr
                            key={row.id}
                            onClick={() => {
                              setSelectedGenericIndex(idx);
                              setEditPanelOpen(true);
                            }}
                            style={{
                              borderTop: '1px solid #EEF1F6',
                              background: idx === selectedGenericIndex ? '#FFFBF0' : '#FFFFFF',
                              cursor: 'pointer',
                            }}
                          >
                            {row.cells.map((c, ci) => {
                              const chipColor = c.chip ? CHIP_COLORS[c.v] : undefined;
                              return (
                                <td
                                  key={ci}
                                  style={{
                                    padding: '10px 14px',
                                    textAlign: c.right ? 'right' : 'left',
                                    color: c.first ? '#0B1B3F' : '#33415C',
                                    fontWeight: c.first ? 600 : 400,
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {chipColor ? (
                                    <span
                                      style={{
                                        padding: '3px 8px',
                                        borderRadius: 999,
                                        background: chipColor[0],
                                        color: chipColor[1],
                                        fontSize: 12,
                                        fontWeight: 600,
                                        whiteSpace: 'nowrap',
                                      }}
                                    >
                                      {c.v}
                                    </span>
                                  ) : (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                      <span>{c.v}</span>
                                      {c.s && (
                                        <span style={{ fontSize: 12, fontWeight: 400, color: '#6B7A95' }}>
                                          {c.s}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {editPanelOpen && (
                <aside
                  key={genericSpec.edit}
                  aria-label={`Edit ${genericSpec.edit}`}
                  style={{
                    flex: '1 1 342px',
                    minWidth: 0,
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <div
                    style={{
                      padding: 16,
                      borderBottom: '1px solid #EEF1F6',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#855A02' }}>
                        Edit {activeMeta.singular}
                      </span>
                      <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                        {genericSpec.edit}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label="Close"
                      onClick={() => setEditPanelOpen(false)}
                      style={{
                        width: 32,
                        height: 32,
                        border: 0,
                        borderRadius: 8,
                        background: '#F3F5F9',
                        fontSize: 16,
                        color: '#4A5A78',
                        cursor: 'pointer',
                      }}
                    >
                      ×
                    </button>
                  </div>
                  <div
                    style={{
                      padding: 16,
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: 12,
                    }}
                  >
                    {genericSpec.form.map((f) => (
                      <label
                        key={f.label}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          fontSize: 12,
                          fontWeight: 600,
                          gridColumn: f.full ? '1 / -1' : 'auto',
                        }}
                      >
                        {f.label}
                        {f.kind === 's' ? (
                          <select
                            defaultValue={f.v}
                            style={{
                              height: 38,
                              padding: '0 8px',
                              border: '1px solid #D5DCE8',
                              borderRadius: 9,
                              font: '400 13px Inter, sans-serif',
                              color: '#0B1B3F',
                              background: '#FFFFFF',
                            }}
                          >
                            <option>{f.v}</option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            defaultValue={f.v}
                            style={{
                              height: 38,
                              padding: '0 10px',
                              border: '1px solid #D5DCE8',
                              borderRadius: 9,
                              font: '400 13px Inter, sans-serif',
                              color: '#0B1B3F',
                            }}
                          />
                        )}
                        {f.hint && (
                          <span style={{ fontWeight: 400, color: '#6B7A95' }}>{f.hint}</span>
                        )}
                      </label>
                    ))}
                  </div>
                  {genericSpec.note && (
                    <p
                      style={{
                        margin: '0 16px',
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: '#FCF6E6',
                        color: '#855A02',
                        fontSize: 12,
                      }}
                    >
                      {genericSpec.note}
                    </p>
                  )}
                  <div style={{ padding: 16, display: 'flex', gap: 8, marginTop: 'auto' }}>
                    <button
                      type="button"
                      onClick={() => setFeedback(`${genericSpec.edit} marked inactive (records in use are never deleted).`)}
                      style={{
                        height: 40,
                        padding: '0 14px',
                        border: '1px solid #F3C1C1',
                        borderRadius: 10,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#A61B1B',
                        cursor: 'pointer',
                      }}
                    >
                      Deactivate
                    </button>
                    <span style={{ flex: 1 }} />
                    <button
                      type="button"
                      onClick={() => setEditPanelOpen(false)}
                      style={{
                        height: 40,
                        padding: '0 14px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 10,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        recordActivity({ who: 'Company Admin', module: 'masters', summary: `Updated ${activeMeta.singular} ${genericSpec.edit}`, from: 'Web admin', relatedPath: `/masters/${activeMeta.slug}`, relatedLabel: genericSpec.edit });
                        setFeedback(`Saved ${genericSpec.edit}.`);
                      }}
                      style={{
                        height: 40,
                        padding: '0 16px',
                        border: 0,
                        borderRadius: 10,
                        background: '#1F5EFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                      }}
                    >
                      Save
                    </button>
                  </div>
                </aside>
              )}
            </>
          )}
        </div>
      )}

      {/* Modals: Add/Edit Custom Field & Import */}
      <ModalWindow
        open={modal !== null}
        onClose={() => setModal(null)}
        module="masters"
        title={modalTitle}
        subtitle={modalSub}
        width={600}
        topOffset={100}
        iconBg="#FCF6E6"
        icon={
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#CA8A04"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d={modalIconPath} />
          </svg>
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setModal(null)}
              style={{
                height: 42,
                padding: '0 16px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleModalSubmit}
              style={{
                height: 42,
                padding: '0 18px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {modalBtn}
            </button>
          </>
        }
      >
        {(modal === 'field' || modal === 'fieldEdit') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Label shown to users
                <input
                  type="text"
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  placeholder="e.g. Screen size"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    color: '#0B1B3F',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Key (for import and API)
                <input
                  type="text"
                  value={fieldKey}
                  onChange={(e) => setFieldKey(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))}
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px ui-monospace, monospace',
                    color: '#0B1B3F',
                  }}
                />
                <span style={{ fontWeight: 400, fontSize: 12, color: '#6B7A95' }}>
                  Letters, numbers and _ only
                </span>
              </label>
            </div>

            <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Field type</legend>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                {FIELD_TYPES.map((t) => {
                  const on = fieldType === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFieldType(t)}
                      style={{
                        height: 44,
                        border: on ? '2px solid #CA8A04' : '1px solid #D5DCE8',
                        borderRadius: 10,
                        background: on ? '#FCF6E6' : '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: on ? '#855A02' : '#33415C',
                        cursor: 'pointer',
                      }}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {fieldType === 'Dropdown' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Options</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {dropdownOptions.map((o) => (
                    <span
                      key={o}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 6px 5px 10px',
                        borderRadius: 999,
                        background: '#FCF6E6',
                        color: '#855A02',
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      {o}
                      <button
                        type="button"
                        aria-label={`Remove ${o}`}
                        onClick={() => setDropdownOptions((prev) => prev.filter((item) => item !== o))}
                        style={{
                          width: 20,
                          height: 20,
                          border: 0,
                          borderRadius: '50%',
                          background: 'rgba(133,90,2,0.12)',
                          color: '#855A02',
                          fontSize: 12,
                          cursor: 'pointer',
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    value={newOptText}
                    onChange={(e) => setNewOptText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newOptText.trim()) {
                        e.preventDefault();
                        setDropdownOptions((prev) => [...prev, newOptText.trim()]);
                        setNewOptText('');
                      }
                    }}
                    placeholder="Add option"
                    aria-label="Add option"
                    style={{
                      height: 30,
                      padding: '0 10px',
                      border: '1px dashed #E3C77A',
                      borderRadius: 999,
                      font: '400 13px Inter, sans-serif',
                      width: 120,
                      color: '#0B1B3F',
                    }}
                  />
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {[
                {
                  name: 'Required',
                  sub: 'Asset can’t be saved without it',
                  on: reqToggle,
                  flip: () => setReqToggle((v) => !v),
                },
                {
                  name: 'Show on handheld',
                  sub: 'Shown on the asset card and when registering in the field',
                  on: mobToggle,
                  flip: () => setMobToggle((v) => !v),
                },
                {
                  name: 'Use as a register filter',
                  sub: 'Adds it to the filters on the asset register',
                  on: filtToggle,
                  flip: () => setFiltToggle((v) => !v),
                },
              ].map((t) => (
                <div
                  key={t.name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '10px 12px',
                    border: '1px solid #EEF1F6',
                    borderRadius: 10,
                  }}
                >
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>{t.name}</span>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>{t.sub}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={t.on}
                    aria-label={t.name}
                    onClick={t.flip}
                    style={{
                      width: 44,
                      height: 26,
                      border: 0,
                      borderRadius: 999,
                      background: t.on ? '#1F5EFF' : '#D5DCE8',
                      padding: 3,
                      display: 'flex',
                      justifyContent: t.on ? 'flex-end' : 'flex-start',
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ width: 20, height: 20, borderRadius: '50%', background: '#FFFFFF' }} />
                  </button>
                </div>
              ))}
            </div>

            <span style={{ fontSize: 12, color: '#6B7A95' }}>
              Applies to: IT equipment and all its sub-categories (386,200 assets). Existing assets get an empty value; required fields are asked for at their next edit.
            </span>
          </div>
        )}

        {modal === 'import' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                padding: 12,
                borderRadius: 12,
                background: '#F7F9FC',
              }}
            >
              <span
                style={{
                  width: 32,
                  height: 38,
                  borderRadius: 6,
                  background: '#E7F6EC',
                  color: '#126B34',
                  fontSize: 9,
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                XLSX
              </span>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>
                  {activeMeta.name.toLowerCase().replace(/ /g, '_')}_2026-12.xlsx
                </span>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>Checked · nothing saved yet</span>
              </div>
              <button
                type="button"
                style={{
                  border: 0,
                  background: 'transparent',
                  font: '600 13px Inter, sans-serif',
                  color: '#1F5EFF',
                  cursor: 'pointer',
                }}
              >
                Change file
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
              <div style={{ padding: 12, borderRadius: 12, background: '#EAF7EF' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#126B34' }}>New</span>
                <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                  318
                </span>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#E6F3FB' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#035C8F' }}>Updates</span>
                <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                  41
                </span>
              </div>
              <div style={{ padding: 12, borderRadius: 12, background: '#FDEEEE' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#A61B1B' }}>Errors</span>
                <span style={{ fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 22, fontWeight: 800 }}>
                  4
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
              {[
                { row: '27', msg: 'Name already used by an active record' },
                { row: '112', msg: 'Required column “Code” is empty' },
              ].map((p) => (
                <div
                  key={p.row}
                  style={{
                    display: 'flex',
                    gap: 10,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: '#FDF6F6',
                  }}
                >
                  <span style={{ color: '#6B7A95', fontVariantNumeric: 'tabular-nums', minWidth: 54 }}>
                    Row {p.row}
                  </span>
                  <span>{p.msg}</span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <a
                href="#template"
                onClick={(e) => {
                  e.preventDefault();
                  setFeedback('Downloaded Excel template.');
                }}
                style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
              >
                Download Excel template
              </a>
              <a
                href="#errors"
                onClick={(e) => {
                  e.preventDefault();
                  setFeedback('Downloaded error rows CSV (formula-safe).');
                }}
                style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}
              >
                Download error rows
              </a>
            </div>
          </div>
        )}
      </ModalWindow>
    </AppShell>
  );
}
