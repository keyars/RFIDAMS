-- ============================================================================
-- Migration 0067: Universal Multi-Industry Presets & 10 Demo Organizations
-- Additive, idempotent migration (safe on all environments).
-- Never hardcodes plaintext passwords — reuses existing admin password_hash.
-- ============================================================================

-- 1. Add industry metadata columns to app.companies
ALTER TABLE app.companies
  ADD COLUMN IF NOT EXISTS industry_type text NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS industry_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 2. Narrow SECURITY DEFINER lookup for the unauthenticated Login screen org selector
CREATE OR REPLACE FUNCTION app.public_list_demo_orgs()
RETURNS TABLE (
  id uuid,
  code text,
  name text,
  industry_type text,
  industry_config jsonb,
  admin_email text,
  asset_count integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, pg_catalog
AS $$
  SELECT
    c.id,
    c.code,
    c.name,
    c.industry_type,
    c.industry_config,
    COALESCE(
      (SELECT u.email::text
         FROM app.users u
         JOIN app.roles r ON r.id = u.role_id
        WHERE u.company_id = c.id
          AND u.status = 'active'
          AND u.signs_in_on IN ('web', 'both')
          AND r.name = 'Company Admin'
        ORDER BY u.created_at ASC
        LIMIT 1),
      ''
    ) AS admin_email,
    (SELECT count(*)::int FROM app.assets a WHERE a.company_id = c.id AND a.is_active = true) AS asset_count
  FROM app.companies c
  WHERE c.is_active = true
    AND (c.industry_config->>'demoOrder') IS NOT NULL
  ORDER BY (c.industry_config->>'demoOrder')::int ASC, c.name ASC;
$$;

REVOKE ALL ON FUNCTION app.public_list_demo_orgs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_list_demo_orgs() TO app_api;

-- 3. Seed 10 Multi-Industry Organizations (idempotent by company code)
DO $$
DECLARE
  v_ref_pw text;
  v_ref_pin text;
  v_orgs jsonb := '[
    {
      "order": 1,
      "code": "HEALTH",
      "name": "Apollo Metro Medical Center",
      "industry_type": "healthcare",
      "industry_label": "Healthcare & Hospital",
      "short_label": "Healthcare",
      "colour": "#0D9488",
      "tagline": "Biomedical devices, ICU/OT tracking, AMC/CMC & NABH compliance",
      "admin_email": "admin@apollo-health.demo",
      "admin_name": "Dr. Priya Nair",
      "branch_code": "AMC-MAIN",
      "branch_name": "Main Hospital Campus",
      "locations": [
        {"code": "ICU-A", "name": "ICU Ward A", "type": "room"},
        {"code": "OT-1", "name": "Operating Theatre 1", "type": "room"},
        {"code": "ER-BAY", "name": "Emergency Trauma Bay", "type": "department"},
        {"code": "RAD-1", "name": "Radiology Suite", "type": "room"}
      ],
      "categories": [
        {"code": "BIO-LIFE", "name": "Life Support & Critical Care"},
        {"code": "BIO-IMG", "name": "Diagnostic Imaging"},
        {"code": "BIO-INF", "name": "Infusion & Monitoring"}
      ],
      "assets": [
        {"code": "MED-VENT-001", "name": "Drager Evita V800 ICU Ventilator", "cat": "BIO-LIFE", "loc": "ICU-A", "mode": "qr_barcode", "cost": 38500},
        {"code": "MED-MON-002", "name": "Philips IntelliVue MX800 Patient Monitor", "cat": "BIO-INF", "loc": "ICU-A", "mode": "qr_barcode", "cost": 14200},
        {"code": "MED-DEF-003", "name": "Zoll R Series Plus Defibrillator", "cat": "BIO-LIFE", "loc": "ER-BAY", "mode": "qr_barcode", "cost": 12800},
        {"code": "MED-PMP-004", "name": "B. Braun Infusomat Space Pump", "cat": "BIO-INF", "loc": "OT-1", "mode": "qr_barcode", "cost": 3400},
        {"code": "MED-CT-005", "name": "GE Revolution EVO CT Scanner", "cat": "BIO-IMG", "loc": "RAD-1", "mode": "tagless", "cost": 420000},
        {"code": "MED-ANES-006", "name": "Mindray A7 Anesthesia Workstation", "cat": "BIO-LIFE", "loc": "OT-1", "mode": "qr_barcode", "cost": 46000}
      ]
    },
    {
      "order": 2,
      "code": "MFG",
      "name": "Titan Precision Manufacturing",
      "industry_type": "manufacturing",
      "industry_label": "Manufacturing & Plant",
      "short_label": "Manufacturing",
      "colour": "#EA580C",
      "tagline": "CNC machinery, forklifts, metrology calibration & tool crib custody",
      "admin_email": "admin@titan-mfg.demo",
      "admin_name": "Rajesh Kulkarni",
      "branch_code": "TPM-P1",
      "branch_name": "Plant 1 — Precision Works",
      "locations": [
        {"code": "CNC-FLR", "name": "CNC Machining Floor", "type": "floor"},
        {"code": "ASM-A", "name": "Assembly Bay A", "type": "department"},
        {"code": "QA-LAB", "name": "Metrology & QA Lab", "type": "room"},
        {"code": "TOOL-CRB", "name": "Central Tool Crib", "type": "store"}
      ],
      "categories": [
        {"code": "MFG-CNC", "name": "CNC & Production Machinery"},
        {"code": "MFG-MHE", "name": "Material Handling"},
        {"code": "MFG-CAL", "name": "Calibration & QA Instruments"}
      ],
      "assets": [
        {"code": "MFG-CNC-001", "name": "Haas VF-4SS Vertical CNC Mill", "cat": "MFG-CNC", "loc": "CNC-FLR", "mode": "tagless", "cost": 94000},
        {"code": "MFG-FLT-002", "name": "Toyota 3-Ton Electric Forklift", "cat": "MFG-MHE", "loc": "ASM-A", "mode": "qr_barcode", "cost": 32000},
        {"code": "MFG-CMM-003", "name": "Mitutoyo Crysta-Apex CMM", "cat": "MFG-CAL", "loc": "QA-LAB", "mode": "qr_barcode", "cost": 68000},
        {"code": "MFG-TRQ-004", "name": "Norbar Digital Torque Calibrator", "cat": "MFG-CAL", "loc": "TOOL-CRB", "mode": "qr_barcode", "cost": 4800},
        {"code": "MFG-CMP-005", "name": "Atlas Copco GA55 Air Compressor", "cat": "MFG-CNC", "loc": "CNC-FLR", "mode": "tagless", "cost": 27500}
      ]
    },
    {
      "order": 3,
      "code": "CORPIT",
      "name": "CoreNine Global Technologies",
      "industry_type": "corporate_it",
      "industry_label": "Corporate IT & Enterprise",
      "short_label": "Corporate IT",
      "colour": "#2563EB",
      "tagline": "Laptops, servers, employee custody & 1-click self-verification",
      "admin_email": "admin@corenine-it.demo",
      "admin_name": "Arjun Mehta",
      "branch_code": "CNG-HQ",
      "branch_name": "Global HQ — Innovation Tower",
      "locations": [
        {"code": "ENG-F3", "name": "Engineering Floor 3", "type": "floor"},
        {"code": "DC-SRV", "name": "Tier-3 Server Room", "type": "room"},
        {"code": "BRD-1", "name": "Executive Boardroom", "type": "room"},
        {"code": "IT-VLT", "name": "IT Asset Vault", "type": "store"}
      ],
      "categories": [
        {"code": "IT-EUC", "name": "End-User Computing"},
        {"code": "IT-NET", "name": "Network & Data Center"},
        {"code": "IT-AV", "name": "AV & Conferencing"}
      ],
      "assets": [
        {"code": "IT-MBP-001", "name": "MacBook Pro 16-inch M4 Max", "cat": "IT-EUC", "loc": "ENG-F3", "mode": "qr_barcode", "cost": 3600},
        {"code": "IT-SW-002", "name": "Cisco Catalyst 9300 Core Switch", "cat": "IT-NET", "loc": "DC-SRV", "mode": "qr_barcode", "cost": 9200},
        {"code": "IT-SRV-003", "name": "Dell PowerEdge R760 Rack Server", "cat": "IT-NET", "loc": "DC-SRV", "mode": "qr_barcode", "cost": 16500},
        {"code": "IT-PRJ-004", "name": "Sony 4K Laser Boardroom Projector", "cat": "IT-AV", "loc": "BRD-1", "mode": "tagless", "cost": 7400},
        {"code": "IT-VID-005", "name": "Poly Studio X70 Video Bar", "cat": "IT-AV", "loc": "IT-VLT", "mode": "qr_barcode", "cost": 4500}
      ]
    },
    {
      "order": 4,
      "code": "HOSP",
      "name": "Grand Meridian Resorts & Hotels",
      "industry_type": "hospitality",
      "industry_label": "Hospitality & Resorts",
      "short_label": "Hospitality",
      "colour": "#D97706",
      "tagline": "Commercial kitchen gear, HVAC chillers, banquet AV & housekeeping",
      "admin_email": "admin@meridian-hotels.demo",
      "admin_name": "Elena Rostova",
      "branch_code": "GMR-MB",
      "branch_name": "Marina Bay Flagship Resort",
      "locations": [
        {"code": "KITCH-1", "name": "Main Culinary Kitchen", "type": "department"},
        {"code": "BALL-1", "name": "Grand Ballroom", "type": "room"},
        {"code": "HVAC-RF", "name": "Rooftop HVAC Plant", "type": "yard"},
        {"code": "HSK-HUB", "name": "Housekeeping Hub", "type": "store"}
      ],
      "categories": [
        {"code": "HSP-KIT", "name": "Commercial Kitchen"},
        {"code": "HSP-HVC", "name": "HVAC & Facility Plant"},
        {"code": "HSP-BNQ", "name": "Banquet & Guest Services"}
      ],
      "assets": [
        {"code": "HSP-OVN-001", "name": "Rational iCombi Pro 20-1/1 Oven", "cat": "HSP-KIT", "loc": "KITCH-1", "mode": "qr_barcode", "cost": 24500},
        {"code": "HSP-CHL-002", "name": "Trane Centrifugal Chiller 400T", "cat": "HSP-HVC", "loc": "HVAC-RF", "mode": "tagless", "cost": 185000},
        {"code": "HSP-DSH-003", "name": "Hobart Flight-Type Dishwasher", "cat": "HSP-KIT", "loc": "KITCH-1", "mode": "qr_barcode", "cost": 31000},
        {"code": "HSP-AUD-004", "name": "QSC Line Array Ballroom Audio", "cat": "HSP-BNQ", "loc": "BALL-1", "mode": "qr_barcode", "cost": 19500},
        {"code": "HSP-CRT-005", "name": "Rubbermaid Executive Housekeeping Cart", "cat": "HSP-BNQ", "loc": "HSK-HUB", "mode": "qr_barcode", "cost": 1850}
      ]
    },
    {
      "order": 5,
      "code": "EDU",
      "name": "St. Xavier University & Campus",
      "industry_type": "education",
      "industry_label": "Education & Campuses",
      "short_label": "Education",
      "colour": "#7C3AED",
      "tagline": "Research labs, robotics, smart classrooms & student equipment loans",
      "admin_email": "admin@stxavier-edu.demo",
      "admin_name": "Prof. Daniel Joseph",
      "branch_code": "SXU-NC",
      "branch_name": "North Academic Campus",
      "locations": [
        {"code": "ROB-LAB", "name": "Robotics & AI Lab", "type": "room"},
        {"code": "AUD-CEN", "name": "Central Auditorium", "type": "room"},
        {"code": "BIO-LAB", "name": "Biotech Research Lab", "type": "room"},
        {"code": "UNI-LIB", "name": "University Library", "type": "building"}
      ],
      "categories": [
        {"code": "EDU-LAB", "name": "Laboratory & Research"},
        {"code": "EDU-AV", "name": "Classroom & AV Tech"},
        {"code": "EDU-FAB", "name": "Fabrication & Makerspace"}
      ],
      "assets": [
        {"code": "EDU-MIC-001", "name": "Zeiss Axio Observer Microscope", "cat": "EDU-LAB", "loc": "BIO-LAB", "mode": "qr_barcode", "cost": 42000},
        {"code": "EDU-3DP-002", "name": "UltiMaker S7 Pro 3D Printer", "cat": "EDU-FAB", "loc": "ROB-LAB", "mode": "qr_barcode", "cost": 11500},
        {"code": "EDU-DSP-003", "name": "Promethean 86-inch Interactive Display", "cat": "EDU-AV", "loc": "AUD-CEN", "mode": "tagless", "cost": 6200},
        {"code": "EDU-OSC-004", "name": "Keysight Oscilloscope DSOX1204G", "cat": "EDU-LAB", "loc": "ROB-LAB", "mode": "qr_barcode", "cost": 3100},
        {"code": "EDU-ARM-005", "name": "UR5e Collaborative Robot Arm", "cat": "EDU-FAB", "loc": "ROB-LAB", "mode": "qr_barcode", "cost": 34000}
      ]
    },
    {
      "order": 6,
      "code": "LOG",
      "name": "SwiftPort Logistics & Cold Chain",
      "industry_type": "logistics",
      "industry_label": "Logistics & Warehousing",
      "short_label": "Logistics",
      "colour": "#0284C7",
      "tagline": "Reach trucks, cold storage loggers, dock equipment & warehouse audits",
      "admin_email": "admin@swiftport-log.demo",
      "admin_name": "Tariq Al-Mansoor",
      "branch_code": "SPL-H1",
      "branch_name": "Port Terminal Hub A",
      "locations": [
        {"code": "CLD-A", "name": "Cold Storage Zone A (-18C)", "type": "store"},
        {"code": "DOCK-2", "name": "Loading Dock Bay 2", "type": "yard"},
        {"code": "RACK-B", "name": "High-Bay Racking B", "type": "rack"},
        {"code": "STG-1", "name": "Cross-Dock Staging", "type": "floor"}
      ],
      "categories": [
        {"code": "LOG-FLT", "name": "Warehouse Fleet & Lift"},
        {"code": "LOG-CLD", "name": "Cold Chain Telemetry"},
        {"code": "LOG-PCK", "name": "Packing & Dock Equipment"}
      ],
      "assets": [
        {"code": "LOG-RCH-001", "name": "Jungheinrich ETV 216i Reach Truck", "cat": "LOG-FLT", "loc": "RACK-B", "mode": "qr_barcode", "cost": 48000},
        {"code": "LOG-PLT-002", "name": "Crown WP 3200 Electric Pallet Jack", "cat": "LOG-FLT", "loc": "DOCK-2", "mode": "qr_barcode", "cost": 6800},
        {"code": "LOG-TMP-003", "name": "Testo 184 T4 Cold-Chain Logger", "cat": "LOG-CLD", "loc": "CLD-A", "mode": "qr_barcode", "cost": 420},
        {"code": "LOG-PRT-004", "name": "Zebra ZT610 Industrial Label Printer", "cat": "LOG-PCK", "loc": "STG-1", "mode": "qr_barcode", "cost": 3900},
        {"code": "LOG-WRP-005", "name": "Lantech Q300 Pallet Stretch Wrapper", "cat": "LOG-PCK", "loc": "DOCK-2", "mode": "tagless", "cost": 18400}
      ]
    },
    {
      "order": 7,
      "code": "CONST",
      "name": "Apex Infrastructure & Construction",
      "industry_type": "construction",
      "industry_label": "Construction & Heavy Equipment",
      "short_label": "Construction",
      "colour": "#B45309",
      "tagline": "Site generators, survey optics, heavy tools & inter-site transfers",
      "admin_email": "admin@apex-const.demo",
      "admin_name": "Vikram Deshmukh",
      "branch_code": "AIC-SY1",
      "branch_name": "Metro Express Site Yard",
      "locations": [
        {"code": "YARD-N", "name": "North Equipment Yard", "type": "yard"},
        {"code": "CRN-BAY", "name": "Crane & Rigging Bay", "type": "yard"},
        {"code": "SRV-OFC", "name": "Survey & Field Office", "type": "room"},
        {"code": "SITE-TL", "name": "Site Tool Crib", "type": "store"}
      ],
      "categories": [
        {"code": "CST-PWR", "name": "Power & Site Generation"},
        {"code": "CST-OPT", "name": "Survey & Laser Optics"},
        {"code": "CST-HVY", "name": "Concrete & Earthworks"}
      ],
      "assets": [
        {"code": "CST-GEN-001", "name": "Caterpillar DE200E0 200kVA Generator", "cat": "CST-PWR", "loc": "YARD-N", "mode": "tagless", "cost": 62000},
        {"code": "CST-TOT-002", "name": "Leica TS16 Robotic Total Station", "cat": "CST-OPT", "loc": "SRV-OFC", "mode": "qr_barcode", "cost": 29500},
        {"code": "CST-BRK-003", "name": "Hilti TE 3000-AVR Concrete Breaker", "cat": "CST-HVY", "loc": "SITE-TL", "mode": "qr_barcode", "cost": 3200},
        {"code": "CST-CMP-004", "name": "Wacker Neuson Plate Compactor", "cat": "CST-HVY", "loc": "CRN-BAY", "mode": "qr_barcode", "cost": 4100},
        {"code": "CST-THM-005", "name": "Fluke Ti480 PRO Thermal Imager", "cat": "CST-OPT", "loc": "SRV-OFC", "mode": "qr_barcode", "cost": 9800}
      ]
    },
    {
      "order": 8,
      "code": "PHARMA",
      "name": "BioGenix Clinical Diagnostics Lab",
      "industry_type": "pharma_lab",
      "industry_label": "Pharma & Research Labs",
      "short_label": "Pharma & Lab",
      "colour": "#059669",
      "tagline": "HPLC analyzers, -80C biobanks, cleanroom IQ/OQ & calibration logs",
      "admin_email": "admin@biogenix-lab.demo",
      "admin_name": "Dr. Kavitha Raman",
      "branch_code": "BGL-CRL",
      "branch_name": "Central Reference Lab",
      "locations": [
        {"code": "PCR-1", "name": "Molecular PCR Suite", "type": "room"},
        {"code": "CLN-B", "name": "ISO-7 Cleanroom B", "type": "room"},
        {"code": "BIO-VLT", "name": "Ultra-Low Cold Vault", "type": "store"},
        {"code": "CHEM-1", "name": "Analytical Chemistry Lab", "type": "room"}
      ],
      "categories": [
        {"code": "PHR-ANL", "name": "Analytical & Chromatography"},
        {"code": "PHR-CLD", "name": "Cold Storage & Biobank"},
        {"code": "PHR-BIO", "name": "Biosafety & Centrifugation"}
      ],
      "assets": [
        {"code": "PHR-HPL-001", "name": "Agilent 1290 Infinity II HPLC", "cat": "PHR-ANL", "loc": "CHEM-1", "mode": "qr_barcode", "cost": 88000},
        {"code": "PHR-FRZ-002", "name": "Thermo Fisher TSX -80C Freezer", "cat": "PHR-CLD", "loc": "BIO-VLT", "mode": "qr_barcode", "cost": 19200},
        {"code": "PHR-CNT-003", "name": "Eppendorf 5920 R Refrigerated Centrifuge", "cat": "PHR-BIO", "loc": "CLN-B", "mode": "qr_barcode", "cost": 16400},
        {"code": "PHR-PCR-004", "name": "Bio-Rad CFX96 Real-Time PCR", "cat": "PHR-ANL", "loc": "PCR-1", "mode": "qr_barcode", "cost": 32500},
        {"code": "PHR-BAL-005", "name": "Mettler Toledo XPR Analytical Balance", "cat": "PHR-ANL", "loc": "CHEM-1", "mode": "qr_barcode", "cost": 8900}
      ]
    },
    {
      "order": 9,
      "code": "RETAIL",
      "name": "Lumina Retail & Mall Group",
      "industry_type": "retail",
      "industry_label": "Retail & Multi-Store",
      "short_label": "Retail",
      "colour": "#DB2777",
      "tagline": "POS terminals, digital signage, EAS security gates & store fixtures",
      "admin_email": "admin@lumina-retail.demo",
      "admin_name": "Nadia Haddad",
      "branch_code": "LRG-CC",
      "branch_name": "City Center Flagship Mall",
      "locations": [
        {"code": "FLG-FLR", "name": "Flagship Sales Floor", "type": "floor"},
        {"code": "POS-CNT", "name": "POS Checkout Counters", "type": "department"},
        {"code": "BCK-VLT", "name": "Backroom Stock Vault", "type": "store"},
        {"code": "SEC-DSK", "name": "Security Command Desk", "type": "room"}
      ],
      "categories": [
        {"code": "RTL-POS", "name": "POS & Checkout Hardware"},
        {"code": "RTL-SGN", "name": "Digital Signage & Display"},
        {"code": "RTL-SEC", "name": "Loss Prevention & Security"}
      ],
      "assets": [
        {"code": "RTL-POS-001", "name": "Toshiba TCx 810 POS Terminal", "cat": "RTL-POS", "loc": "POS-CNT", "mode": "qr_barcode", "cost": 2600},
        {"code": "RTL-SGN-002", "name": "Samsung 75-inch QMR Digital Signage", "cat": "RTL-SGN", "loc": "FLG-FLR", "mode": "tagless", "cost": 4800},
        {"code": "RTL-EAS-003", "name": "Sensormatic Synergy EAS Gate", "cat": "RTL-SEC", "loc": "FLG-FLR", "mode": "tagless", "cost": 7200},
        {"code": "RTL-SCN-004", "name": "Zebra DS9908 Hybrid Barcode Scanner", "cat": "RTL-POS", "loc": "POS-CNT", "mode": "qr_barcode", "cost": 650},
        {"code": "RTL-MOB-005", "name": "Honeywell Dolphin CT45 Mobile Terminal", "cat": "RTL-POS", "loc": "BCK-VLT", "mode": "qr_barcode", "cost": 1450}
      ]
    },
    {
      "order": 10,
      "code": "ENERGY",
      "name": "Helios Energy & Facilities Corp",
      "industry_type": "facilities",
      "industry_label": "Energy, Utilities & Facilities",
      "short_label": "Energy & Utilities",
      "colour": "#4F46E5",
      "tagline": "Substations, solar inverters, UPS banks & preventive inspection logs",
      "admin_email": "admin@helios-energy.demo",
      "admin_name": "Suresh Menon",
      "branch_code": "HEF-GOC",
      "branch_name": "Grid Operations Center",
      "locations": [
        {"code": "SUB-1", "name": "Primary Substation 1", "type": "yard"},
        {"code": "INV-RM", "name": "Solar Inverter Room", "type": "room"},
        {"code": "UPS-BNK", "name": "UPS & Battery Bank", "type": "room"},
        {"code": "FLT-BAY", "name": "Field Fleet Bay", "type": "yard"}
      ],
      "categories": [
        {"code": "ENR-GRD", "name": "Power Distribution & Grid"},
        {"code": "ENR-UPS", "name": "Backup Power & Inverters"},
        {"code": "ENR-TST", "name": "Diagnostics & Safety Gear"}
      ],
      "assets": [
        {"code": "ENR-TRF-001", "name": "ABB 2500kVA Dry-Type Transformer", "cat": "ENR-GRD", "loc": "SUB-1", "mode": "tagless", "cost": 115000},
        {"code": "ENR-INV-002", "name": "SMA Sunny Central 2500 Inverter", "cat": "ENR-UPS", "loc": "INV-RM", "mode": "qr_barcode", "cost": 64000},
        {"code": "ENR-UPS-003", "name": "Eaton 93PM 200kVA UPS Bank", "cat": "ENR-UPS", "loc": "UPS-BNK", "mode": "qr_barcode", "cost": 52000},
        {"code": "ENR-CAM-004", "name": "FLIR T865 High-Res Thermal Camera", "cat": "ENR-TST", "loc": "FLT-BAY", "mode": "qr_barcode", "cost": 21500},
        {"code": "ENR-MEG-005", "name": "Megger MIT1025 Insulation Tester", "cat": "ENR-TST", "loc": "FLT-BAY", "mode": "qr_barcode", "cost": 6800}
      ]
    }
  ]'::jsonb;
  v_org jsonb;
  v_loc jsonb;
  v_cat jsonb;
  v_ast jsonb;
  v_comp_id uuid;
  v_admin_role_id uuid;
  v_officer_role_id uuid;
  v_emp_role_id uuid;
  v_admin_user_id uuid;
  v_branch_id uuid;
  v_root_loc_id uuid;
  v_loc_id uuid;
  v_loc_path ltree;
  v_cat_id uuid;
  v_login_id text;
BEGIN
  -- Reuse password_hash / pin_hash from any existing active admin user (zero plaintext secrets)
  SELECT password_hash, pin_hash
    INTO v_ref_pw, v_ref_pin
    FROM app.users
   WHERE password_hash IS NOT NULL
   ORDER BY (CASE WHEN lower(login_id) = 'sthomas' THEN 0 ELSE 1 END), created_at ASC
   LIMIT 1;

  IF v_ref_pw IS NULL THEN
    RAISE NOTICE 'No existing user password_hash found; skipping demo org seeding.';
    RETURN;
  END IF;

  FOR v_org IN SELECT * FROM jsonb_array_elements(v_orgs) LOOP
    -- 3a. Upsert Company
    INSERT INTO app.companies (
      code, name, base_currency, fiscal_year_start_month, time_zone, date_format, default_language,
      industry_type, industry_config, settings, is_active
    ) VALUES (
      v_org->>'code',
      v_org->>'name',
      'USD',
      1,
      'Asia/Dubai',
      'DD MMM YYYY',
      'en',
      v_org->>'industry_type',
      jsonb_build_object(
        'demoOrder', (v_org->>'order')::int,
        'industryLabel', v_org->>'industry_label',
        'shortLabel', v_org->>'short_label',
        'colour', v_org->>'colour',
        'tagline', v_org->>'tagline'
      ),
      jsonb_build_object(
        'primary_colour', v_org->>'colour',
        'security', jsonb_build_object(
          'web', jsonb_build_object('mfa', 'optional')
        )
      ),
      true
    )
    ON CONFLICT (code) DO UPDATE
      SET name = EXCLUDED.name,
          industry_type = EXCLUDED.industry_type,
          industry_config = EXCLUDED.industry_config
    RETURNING id INTO v_comp_id;

    -- 3b. Roles: Company Admin, Asset Officer, Employee
    INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour)
    VALUES (v_comp_id, 'Company Admin', 'Full access across all branches and settings', true, 'all_branches', v_org->>'colour')
    ON CONFLICT (company_id, name) DO NOTHING;

    SELECT id INTO v_admin_role_id FROM app.roles WHERE company_id = v_comp_id AND name = 'Company Admin';

    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    SELECT v_comp_id, v_admin_role_id, p.key, 'full'
      FROM app.permissions p
    ON CONFLICT (role_id, permission_key) DO NOTHING;

    INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour)
    VALUES (v_comp_id, 'Asset Officer', 'Manages assets, check-outs, usage logs, transfers, maintenance and reports without audit access', true, 'all_branches', '#0F5C5C')
    ON CONFLICT (company_id, name) DO NOTHING;

    SELECT id INTO v_officer_role_id FROM app.roles WHERE company_id = v_comp_id AND name = 'Asset Officer';

    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    SELECT v_comp_id, v_officer_role_id, p.key, 'full'
      FROM app.permissions p
     WHERE p.key IN (
       'asset.read', 'asset.create', 'asset.update', 'asset.report_issue', 'asset.resolve_issue',
       'location.read', 'master.read', 'operation.read', 'transfer.request',
       'checkout.manage', 'maintenance.manage', 'report.read', 'report.export'
     )
    ON CONFLICT (role_id, permission_key) DO NOTHING;

    INSERT INTO app.roles (company_id, name, description, is_system, data_scope, colour)
    VALUES (v_comp_id, 'Employee', 'Self-service access to view assigned assets, confirm custody and report issues', true, 'all_branches', '#2563EB')
    ON CONFLICT (company_id, name) DO NOTHING;

    SELECT id INTO v_emp_role_id FROM app.roles WHERE company_id = v_comp_id AND name = 'Employee';

    INSERT INTO app.role_permissions (company_id, role_id, permission_key, level)
    SELECT v_comp_id, v_emp_role_id, p.key, 'full'
      FROM app.permissions p
     WHERE p.key IN ('asset.read', 'asset.report_issue', 'location.read')
    ON CONFLICT (role_id, permission_key) DO NOTHING;

    -- 3c. Branch + Root Location
    INSERT INTO app.branches (company_id, code, name, time_zone, is_active)
    VALUES (v_comp_id, v_org->>'branch_code', v_org->>'branch_name', 'Asia/Dubai', true)
    ON CONFLICT (company_id, code) DO NOTHING;

    SELECT id INTO v_branch_id
      FROM app.branches
     WHERE company_id = v_comp_id AND code = (v_org->>'branch_code');

    INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type, is_active)
    VALUES (v_comp_id, v_branch_id, NULL, (v_org->>'branch_code') || '-ROOT', v_org->>'branch_name', 'building', true)
    ON CONFLICT (company_id, code) DO NOTHING;

    SELECT id INTO v_root_loc_id
      FROM app.locations
     WHERE company_id = v_comp_id AND code = (v_org->>'branch_code') || '-ROOT';

    UPDATE app.branches
       SET location_root_id = v_root_loc_id
     WHERE id = v_branch_id AND location_root_id IS NULL;

    -- 3d. Child Locations
    FOR v_loc IN SELECT * FROM jsonb_array_elements(v_org->'locations') LOOP
      INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type, is_active)
      VALUES (
        v_comp_id,
        v_branch_id,
        v_root_loc_id,
        v_loc->>'code',
        v_loc->>'name',
        (v_loc->>'type')::app.location_type,
        true
      )
      ON CONFLICT (company_id, code) DO NOTHING;
    END LOOP;

    -- 3e. Categories
    FOR v_cat IN SELECT * FROM jsonb_array_elements(v_org->'categories') LOOP
      INSERT INTO app.categories (company_id, code, name, colour, is_active)
      VALUES (v_comp_id, v_cat->>'code', v_cat->>'name', v_org->>'colour', true)
      ON CONFLICT (company_id, code) DO NOTHING;
    END LOOP;

    -- 3f. Admin User (Web + Mobile, optional MFA so demo login is 1 step)
    v_login_id := lower(v_org->>'code') || '_admin';
    SELECT id INTO v_admin_user_id
      FROM app.users
     WHERE company_id = v_comp_id AND lower(email::text) = lower(v_org->>'admin_email')
     LIMIT 1;

    IF v_admin_user_id IS NULL THEN
      INSERT INTO app.users (
        company_id, full_name, email, login_id, role_id, signs_in_on, status,
        password_hash, pin_hash, pin_set_at, mfa_enabled, default_branch_id
      ) VALUES (
        v_comp_id,
        v_org->>'admin_name',
        v_org->>'admin_email',
        v_login_id,
        v_admin_role_id,
        'both',
        'active',
        v_ref_pw,
        v_ref_pin,
        CASE WHEN v_ref_pin IS NOT NULL THEN now() ELSE NULL END,
        false,
        v_branch_id
      )
      RETURNING id INTO v_admin_user_id;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM app.user_scopes WHERE user_id = v_admin_user_id AND scope_all = true) THEN
      INSERT INTO app.user_scopes (company_id, user_id, scope_all)
      VALUES (v_comp_id, v_admin_user_id, true);
    END IF;

    -- 3g. Industry Sample Assets
    FOR v_ast IN SELECT * FROM jsonb_array_elements(v_org->'assets') LOOP
      SELECT id INTO v_cat_id
        FROM app.categories
       WHERE company_id = v_comp_id AND code = (v_ast->>'cat')
       LIMIT 1;

      SELECT id, path INTO v_loc_id, v_loc_path
        FROM app.locations
       WHERE company_id = v_comp_id AND code = (v_ast->>'loc')
       LIMIT 1;

      IF v_cat_id IS NOT NULL AND v_loc_id IS NOT NULL THEN
        INSERT INTO app.assets (
          company_id, asset_code, name, category_id, branch_id, location_id, location_path,
          status, condition, tag_state, barcode_value, qr_value, tracking_mode,
          purchase_date, cost, currency, warranty_end, amc_end, is_active, created_by, updated_by
        ) VALUES (
          v_comp_id,
          v_ast->>'code',
          v_ast->>'name',
          v_cat_id,
          v_branch_id,
          v_loc_id,
          v_loc_path,
          'in_use',
          'good',
          'not_tagged',
          'BC-' || (v_ast->>'code'),
          'QR-' || (v_ast->>'code'),
          v_ast->>'mode',
          current_date - interval '180 days',
          (v_ast->>'cost')::numeric,
          'USD',
          current_date + interval '185 days',
          current_date + interval '90 days',
          true,
          v_admin_user_id,
          v_admin_user_id
        )
        ON CONFLICT (company_id, asset_code) DO NOTHING;
      END IF;
    END LOOP;

    -- 3h. Refresh expected_asset_count on seeded locations
    UPDATE app.locations l
       SET expected_asset_count = (
         SELECT count(*)::int FROM app.assets a
          WHERE a.company_id = v_comp_id AND a.location_id = l.id AND a.is_active = true
       )
     WHERE l.company_id = v_comp_id;
  END LOOP;
END $$;
