export interface IndustryTerminology {
  complianceTabLabel: string;
  profileTitle: string;
  idLabel: string;
  readinessLabel: string;
  standardRef: string;
  certPlaceholder: string;
  pdfTitle: string;
  signoffLeft: string;
  signoffRight: string;
  riskLabels: Record<'life_support' | 'critical' | 'general', string>;
  readinessLabels: Record<'ready' | 'in_use' | 'needs_sanitization' | 'in_sterilization' | 'quarantined', string>;
}

export interface IndustryModules {
  rfid_hardware: boolean;
  calibration_compliance: boolean;
  amc_coverage_contracts: boolean;
  sanitization_readiness: boolean;
  usage_cost_per_use: boolean;
  kits_and_accessories: boolean;
  employee_self_verify: boolean;
}

export interface IndustryConfigShape {
  industryLabel?: string;
  shortLabel?: string;
  colour?: string;
  tagline?: string;
  brandKey?: string;
  modules?: Partial<IndustryModules>;
  terminology?: Partial<IndustryTerminology>;
}

export const DEFAULT_MODULES: IndustryModules = {
  rfid_hardware: false,
  calibration_compliance: true,
  amc_coverage_contracts: true,
  sanitization_readiness: true,
  usage_cost_per_use: true,
  kits_and_accessories: true,
  employee_self_verify: true,
};

export const DEFAULT_TERMINOLOGY: IndustryTerminology = {
  complianceTabLabel: 'Coverage & Compliance',
  profileTitle: 'Asset & Compliance Profile',
  idLabel: 'Asset / Serial Tag ID',
  readinessLabel: 'Asset Readiness',
  standardRef: 'ISO 9001 / Internal QA',
  certPlaceholder: 'CERT-2026-001',
  pdfTitle: 'Equipment History & Compliance Card',
  signoffLeft: 'Engineer / Custodian Signature',
  signoffRight: 'Quality / Compliance Officer Signature',
  riskLabels: {
    life_support: 'Mission-Critical (Tier 1)',
    critical: 'Important (Tier 2)',
    general: 'Standard (Tier 3)',
  },
  readinessLabels: {
    ready: 'Ready / Available',
    in_use: 'In Use',
    needs_sanitization: 'Needs Service / Check',
    in_sterilization: 'In Servicing',
    quarantined: 'Quarantined / Hold',
  },
};

export function getIndustryTerminology(
  _industryType?: string,
  config?: IndustryConfigShape | null,
): IndustryTerminology {
  const t = config?.terminology;
  if (!t) return DEFAULT_TERMINOLOGY;
  return {
    complianceTabLabel: t.complianceTabLabel || DEFAULT_TERMINOLOGY.complianceTabLabel,
    profileTitle: t.profileTitle || DEFAULT_TERMINOLOGY.profileTitle,
    idLabel: t.idLabel || DEFAULT_TERMINOLOGY.idLabel,
    readinessLabel: t.readinessLabel || DEFAULT_TERMINOLOGY.readinessLabel,
    standardRef: t.standardRef || DEFAULT_TERMINOLOGY.standardRef,
    certPlaceholder: t.certPlaceholder || DEFAULT_TERMINOLOGY.certPlaceholder,
    pdfTitle: t.pdfTitle || DEFAULT_TERMINOLOGY.pdfTitle,
    signoffLeft: t.signoffLeft || DEFAULT_TERMINOLOGY.signoffLeft,
    signoffRight: t.signoffRight || DEFAULT_TERMINOLOGY.signoffRight,
    riskLabels: {
      ...DEFAULT_TERMINOLOGY.riskLabels,
      ...(t.riskLabels ?? {}),
    },
    readinessLabels: {
      ...DEFAULT_TERMINOLOGY.readinessLabels,
      ...(t.readinessLabels ?? {}),
    },
  };
}

export function getIndustryModules(config?: IndustryConfigShape | null): IndustryModules {
  return {
    ...DEFAULT_MODULES,
    ...(config?.modules ?? {}),
  };
}

export function getOrgMonogram(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p && !['&', 'and', 'of', 'the', 'pvt', 'ltd', 'llc', 'corp', 'inc'].includes(p.toLowerCase()));
  if (parts.length === 0) return 'AL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}
