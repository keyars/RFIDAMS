-- ============================================================================
-- Migration 0077:
--   1. Fix app.public_list_demo_orgs() to prefer primary admin (sthomas /
--      sara.thomas@company.example) for ACME-UAE.
--   2. Scale all 10 multi-industry demo organizations to 5,000 realistic
--      active assets EACH (50,000 total) spread across:
--        - 3 Branches per org
--        - 12+ child Locations per org
--        - 5 Categories & 10+ Sub-Categories per org
-- 100% additive & idempotent. Never touches ACME-UAE assets.
-- ============================================================================

-- 1. Prefer sthomas (sara.thomas@company.example) in Login org selector for ACME-UAE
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
        ORDER BY (CASE WHEN lower(u.login_id) = 'sthomas' THEN 0 WHEN u.mfa_enabled THEN 1 ELSE 2 END), u.created_at ASC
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

-- 2. Add branches, locations, categories, sub-categories & scale to 5,000 assets per org
DO $$
DECLARE
  v_specs jsonb := '[
    {
      "code": "HEALTH",
      "branches": [
        { "code": "AMC-NORTH", "name": "North Specialty Wing", "locs": [
          { "code": "N-ICU-2", "name": "NICU & Pediatric ICU", "type": "room" },
          { "code": "N-OT-2", "name": "Cardiac OT Suite 2", "type": "room" },
          { "code": "N-DIA-1", "name": "Dialysis Center", "type": "department" },
          { "code": "N-LAB-1", "name": "Clinical Pathology Lab", "type": "room" }
        ]},
        { "code": "AMC-OUT", "name": "Outpatient & Diagnostics Tower", "locs": [
          { "code": "O-MRI-1", "name": "MRI & Imaging Bay", "type": "room" },
          { "code": "O-ER-2", "name": "Urgent Care Triage", "type": "department" },
          { "code": "O-WRD-3", "name": "Inpatient Ward 3B", "type": "floor" },
          { "code": "O-BME-1", "name": "Biomedical Store & Workshop", "type": "store" }
        ]}
      ],
      "extra_cats": [
        { "code": "BIO-SURG", "name": "Surgical & OT Systems" },
        { "code": "BIO-FURN", "name": "Hospital Beds & Mobility" }
      ],
      "names": ["ICU Ventilator", "Patient Monitor", "Infusion Pump", "Syringe Pump", "Defibrillator", "Ultrasound Probe", "Hospital ICU Bed", "Oxygen Concentrator", "Portable X-Ray", "ECG Machine", "Dialysis Unit", "Pulse Oximeter"]
    },
    {
      "code": "MFG",
      "branches": [
        { "code": "TPM-P2", "name": "Plant 2 — Stamping & Welding", "locs": [
          { "code": "P2-PRS", "name": "Press Line A", "type": "floor" },
          { "code": "P2-WLD", "name": "Robotic Welding Cell", "type": "department" },
          { "code": "P2-QA", "name": "Inline QA Station", "type": "room" },
          { "code": "P2-STR", "name": "Spare Parts Crib", "type": "store" }
        ]},
        { "code": "TPM-P3", "name": "Plant 3 — Assembly & Dispatch", "locs": [
          { "code": "P3-ASM", "name": "Final Assembly Line", "type": "floor" },
          { "code": "P3-PCK", "name": "Packaging Zone", "type": "department" },
          { "code": "P3-YRD", "name": "Finished Goods Yard", "type": "yard" },
          { "code": "P3-MNT", "name": "Maintenance Workshop", "type": "store" }
        ]}
      ],
      "extra_cats": [
        { "code": "MFG-WLD", "name": "Welding & Fabrication" },
        { "code": "MFG-TOL", "name": "Precision Hand Tooling" }
      ],
      "names": ["CNC Milling Spindle", "Torque Wrench Digital", "Vernier Caliper", "Electric Forklift", "MIG Welding Unit", "Hydraulic Press", "Air Compressor", "Laser Distance Gauge", "Micrometer Set", "Pallet Stacker", "Vibration Analyzer", "Impact Driver"]
    },
    {
      "code": "CORPIT",
      "branches": [
        { "code": "OCS-BLR", "name": "Bengaluru R&D Center", "locs": [
          { "code": "BLR-DEV", "name": "Product Dev Floor 5", "type": "floor" },
          { "code": "BLR-QA", "name": "QA Device Lab", "type": "room" },
          { "code": "BLR-MTG", "name": "Client Demo Suite", "type": "room" },
          { "code": "BLR-IT", "name": "IT Storage Room", "type": "store" }
        ]},
        { "code": "OCS-HYD", "name": "Hyderabad Delivery Hub", "locs": [
          { "code": "HYD-F2", "name": "Engineering Bay 2", "type": "floor" },
          { "code": "HYD-SRV", "name": "Edge Server Closet", "type": "room" },
          { "code": "HYD-TRN", "name": "Training Center", "type": "room" },
          { "code": "HYD-DSK", "name": "IT Helpdesk Hub", "type": "store" }
        ]}
      ],
      "extra_cats": [
        { "code": "IT-MOB", "name": "Test Phones & Tablets" },
        { "code": "IT-FUR", "name": "Workstations & Ergonomics" }
      ],
      "names": ["MacBook Pro 16", "Dell Latitude Laptop", "27-inch 4K Monitor", "USB-C Docking Station", "iPhone QA Device", "iPad Pro Test Unit", "Cisco Access Point", "Rack Server Blade", "Conference Video Bar", "Mechanical Keyboard", "Noise-Cancel Headset", "UPS Battery Module"]
    },
    {
      "code": "HOSP",
      "branches": [
        { "code": "GMR-CITY", "name": "City Business Hotel", "locs": [
          { "code": "CTY-KIT", "name": "All-Day Dining Kitchen", "type": "department" },
          { "code": "CTY-CNF", "name": "Conference Wing", "type": "floor" },
          { "code": "CTY-LND", "name": "Laundry Plant", "type": "room" },
          { "code": "CTY-HSK", "name": "Housekeeping Store", "type": "store" }
        ]},
        { "code": "GMR-VILLA", "name": "Beachside Villas & Spa", "locs": [
          { "code": "VLA-SPA", "name": "Wellness & Spa Wing", "type": "building" },
          { "code": "VLA-POL", "name": "Poolside Plant Room", "type": "yard" },
          { "code": "VLA-GRD", "name": "Grounds & Buggy Bay", "type": "yard" },
          { "code": "VLA-BQT", "name": "Sunset Pavilion AV", "type": "room" }
        ]}
      ],
      "extra_cats": [
        { "code": "HSP-RMS", "name": "Guest Room Appliances" },
        { "code": "HSP-LND", "name": "Laundry & Housekeeping" }
      ],
      "names": ["Commercial Combi Oven", "Chiller AH Unit", "Guestroom Mini-Bar", "Espresso Machine", "Housekeeping Cart", "Banquet Speaker Set", "Industrial Washer", "Pool Filtration Pump", "Golf Cart Buggy", "Smart TV 55-inch", "Steam Iron Station", "Vacuum Cleaner"]
    },
    {
      "code": "EDU",
      "branches": [
        { "code": "SXU-SCI", "name": "Science & Engineering Block", "locs": [
          { "code": "SCI-PHY", "name": "Physics & Optics Lab", "type": "room" },
          { "code": "SCI-CHM", "name": "Chemistry Lab 2", "type": "room" },
          { "code": "SCI-SEM", "name": "Seminar Hall B", "type": "room" },
          { "code": "SCI-STR", "name": "Equipment Issue Desk", "type": "store" }
        ]},
        { "code": "SXU-SPT", "name": "Media & Innovation Annex", "locs": [
          { "code": "MED-STD", "name": "Broadcast Studio", "type": "room" },
          { "code": "MED-MK", "name": "Makerspace Hub", "type": "floor" },
          { "code": "MED-CMP", "name": "Computer Lab 4", "type": "room" },
          { "code": "MED-LIB", "name": "Digital Archive Room", "type": "room" }
        ]}
      ],
      "extra_cats": [
        { "code": "EDU-IT", "name": "Campus Computers & Tablets" },
        { "code": "EDU-FUR", "name": "Classroom Furniture" }
      ],
      "names": ["Compound Microscope", "Digital Oscilloscope", "3D Printer Pro", "Interactive Smartboard", "Lab Desktop PC", "Student Tablet", "Ceiling Projector", "DSLR Studio Camera", "Function Generator", "Soldering Workstation", "Robotic Arm Kit", "Science Lab Bench"]
    },
    {
      "code": "LOG",
      "branches": [
        { "code": "SPL-H2", "name": "Inland Distribution Center", "locs": [
          { "code": "H2-RCK", "name": "High-Bay Aisle C", "type": "rack" },
          { "code": "H2-DCK", "name": "Outbound Dock 4", "type": "yard" },
          { "code": "H2-CLD", "name": "Chiller Zone B", "type": "store" },
          { "code": "H2-STG", "name": "Dispatch Staging", "type": "floor" }
        ]},
        { "code": "SPL-AIR", "name": "Air Cargo Terminal", "locs": [
          { "code": "AIR-SEC", "name": "Cargo Screening Bay", "type": "department" },
          { "code": "AIR-ULD", "name": "ULD Build Zone", "type": "floor" },
          { "code": "AIR-OFC", "name": "Operations Control", "type": "room" },
          { "code": "AIR-CHG", "name": "Battery Charging Bay", "type": "store" }
        ]}
      ],
      "extra_cats": [
        { "code": "LOG-SCN", "name": "Handheld Scanners & IT" },
        { "code": "LOG-SAF", "name": "Safety & Dock Hardware" }
      ],
      "names": ["Reach Truck Electric", "Pallet Jack Powered", "Cold-Chain Data Logger", "Barcode Handheld", "Industrial Label Printer", "Stretch Wrap Machine", "Weighing Floor Scale", "Dock Leveler Unit", "Conveyor Roller Bank", "Battery Charger 48V", "Air Curtain Unit", "Safety Barrier Gate"]
    },
    {
      "code": "CONST",
      "branches": [
        { "code": "AIC-SY2", "name": "Bridge Project Site B", "locs": [
          { "code": "SY2-EXC", "name": "Excavation Zone", "type": "yard" },
          { "code": "SY2-BAT", "name": "Concrete Batch Plant", "type": "yard" },
          { "code": "SY2-LAB", "name": "Material Test Lab", "type": "room" },
          { "code": "SY2-TL", "name": "Site B Tool Container", "type": "store" }
        ]},
        { "code": "AIC-DEP", "name": "Central Plant Depot", "locs": [
          { "code": "DEP-HVY", "name": "Heavy Machinery Bay", "type": "yard" },
          { "code": "DEP-SVC", "name": "Service Garage", "type": "building" },
          { "code": "DEP-ELC", "name": "Electrical Store", "type": "store" },
          { "code": "DEP-OPT", "name": "Survey Vault", "type": "room" }
        ]}
      ],
      "extra_cats": [
        { "code": "CST-TLS", "name": "Power & Site Tools" },
        { "code": "CST-SAF", "name": "PPE & Site Safety" }
      ],
      "names": ["Diesel Generator 200kVA", "Robotic Total Station", "Concrete Vibrator", "Demolition Breaker", "Plate Compactor", "Tower Light Mast", "Thermal Camera", "Rebar Bending Machine", "Core Drill Rig", "Laser Level Kit", "Welding Inverter", "Submersible Pump"]
    },
    {
      "code": "PHARMA",
      "branches": [
        { "code": "BGL-MFG", "name": "Formulation & QC Block", "locs": [
          { "code": "QC-MIC", "name": "Microbiology Lab", "type": "room" },
          { "code": "QC-STB", "name": "Stability Chamber Wing", "type": "room" },
          { "code": "QC-CLN", "name": "Cleanroom Suite C", "type": "room" },
          { "code": "QC-VLT", "name": "Sample Archive Vault", "type": "store" }
        ]},
        { "code": "BGL-SAT", "name": "Satellite Diagnostic Center", "locs": [
          { "code": "SAT-HEM", "name": "Hematology Bay", "type": "room" },
          { "code": "SAT-PCR", "name": "Rapid PCR Suite", "type": "room" },
          { "code": "SAT-CLD", "name": "Reagent Cold Room", "type": "store" },
          { "code": "SAT-REC", "name": "Sample Receiving", "type": "department" }
        ]}
      ],
      "extra_cats": [
        { "code": "PHR-TMP", "name": "Monitoring & Chambers" },
        { "code": "PHR-GLS", "name": "Pipetting & Prep Gear" }
      ],
      "names": ["HPLC System", "Ultra-Low Freezer -80C", "Refrigerated Centrifuge", "Real-Time PCR Cycler", "Analytical Balance", "Biosafety Cabinet", "CO2 Incubator", "Autoclave Sterilizer", "Spectrophotometer UV", "Multi-Channel Pipette", "Particle Counter", "pH / Conductivity Meter"]
    },
    {
      "code": "RETAIL",
      "branches": [
        { "code": "LRG-MALL2", "name": "Harborview Mall Store", "locs": [
          { "code": "M2-FLR", "name": "Main Sales Floor", "type": "floor" },
          { "code": "M2-POS", "name": "Express Checkout", "type": "department" },
          { "code": "M2-BCK", "name": "Backroom Stockroom", "type": "store" },
          { "code": "M2-OFC", "name": "Store Manager Office", "type": "room" }
        ]},
        { "code": "LRG-OUT", "name": "Metro Express Outlet", "locs": [
          { "code": "EO-FLR", "name": "Outlet Floor", "type": "floor" },
          { "code": "EO-POS", "name": "Counter Zone", "type": "department" },
          { "code": "EO-STG", "name": "Parcel Pickup Locker", "type": "store" },
          { "code": "EO-SEC", "name": "CCTV & Security Room", "type": "room" }
        ]}
      ],
      "extra_cats": [
        { "code": "RTL-FIX", "name": "Fixtures & Shelving" },
        { "code": "RTL-HVAC", "name": "Store Climate & Lighting" }
      ],
      "names": ["POS Touchscreen Terminal", "Digital Signage 75in", "EAS Security Gate", "Handheld Barcode Scanner", "Receipt Thermal Printer", "Mobile Inventory Terminal", "Smart Shelf Display", "CCTV Dome Camera", "Queue Kiosk Stand", "Card Payment Terminal", "Label Price Printer", "LED Track Fixture"]
    },
    {
      "code": "ENERGY",
      "branches": [
        { "code": "HEF-SOL", "name": "Solar Park Alpha", "locs": [
          { "code": "SOL-INV", "name": "Inverter Station 2", "type": "room" },
          { "code": "SOL-SWG", "name": "Switchgear Bay", "type": "yard" },
          { "code": "SOL-WTH", "name": "Weather Mast Zone", "type": "yard" },
          { "code": "SOL-STR", "name": "O&M Spares Container", "type": "store" }
        ]},
        { "code": "HEF-SUB2", "name": "North Grid Substation", "locs": [
          { "code": "S2-TRF", "name": "Transformer Yard B", "type": "yard" },
          { "code": "S2-CTL", "name": "SCADA Control Room", "type": "room" },
          { "code": "S2-BAT", "name": "DC Battery Room", "type": "room" },
          { "code": "S2-TST", "name": "HV Test Workshop", "type": "store" }
        ]}
      ],
      "extra_cats": [
        { "code": "ENR-MET", "name": "Smart Meters & SCADA" },
        { "code": "ENR-SAF", "name": "HV Safety & PPE" }
      ],
      "names": ["Power Transformer", "Solar String Inverter", "UPS Battery Module", "Thermal Imager Pro", "Insulation Tester", "Protection Relay", "Circuit Breaker 33kV", "Power Quality Analyzer", "Pyranometer Sensor", "SCADA RTU Panel", "Earth Resistance Meter", "Clamp Multimeter"]
    }
  ]'::jsonb;
  v_s jsonb;
  v_b jsonb;
  v_l jsonb;
  v_c jsonb;
  v_comp_id uuid;
  v_admin_id uuid;
  v_branch_id uuid;
  v_root_id uuid;
  v_cat RECORD;
  v_loc_ids uuid[];
  v_branch_ids uuid[];
  v_cat_ids uuid[];
  v_subcat_ids uuid[];
  v_cc_ids uuid[];
  v_mfg_id uuid;
  v_mdl_id uuid;
  v_names text[];
  v_existing int;
  v_need int;
  v_prefix text;
  v_target int := 5000;
BEGIN
  FOR v_s IN SELECT * FROM jsonb_array_elements(v_specs) LOOP
    v_prefix := v_s->>'code';
    SELECT id INTO v_comp_id FROM app.companies WHERE code = v_prefix LIMIT 1;
    IF v_comp_id IS NULL THEN CONTINUE; END IF;
    SELECT id INTO v_admin_id FROM app.users WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;

    -- 2a. Add 2 extra branches + locations
    FOR v_b IN SELECT * FROM jsonb_array_elements(v_s->'branches') LOOP
      INSERT INTO app.branches (company_id, code, name, time_zone, is_active)
      VALUES (v_comp_id, v_b->>'code', v_b->>'name', 'Asia/Dubai', true)
      ON CONFLICT (company_id, code) DO NOTHING;

      SELECT id INTO v_branch_id FROM app.branches WHERE company_id = v_comp_id AND code = (v_b->>'code') LIMIT 1;

      INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type, is_active)
      VALUES (v_comp_id, v_branch_id, NULL, (v_b->>'code') || '-ROOT', v_b->>'name', 'building', true)
      ON CONFLICT (company_id, code) DO NOTHING;

      SELECT id INTO v_root_id FROM app.locations WHERE company_id = v_comp_id AND code = (v_b->>'code') || '-ROOT' LIMIT 1;
      UPDATE app.branches SET location_root_id = v_root_id WHERE id = v_branch_id AND location_root_id IS NULL;

      FOR v_l IN SELECT * FROM jsonb_array_elements(v_b->'locs') LOOP
        INSERT INTO app.locations (company_id, branch_id, parent_id, code, name, type, is_active)
        VALUES (v_comp_id, v_branch_id, v_root_id, v_l->>'code', v_l->>'name', (v_l->>'type')::app.location_type, true)
        ON CONFLICT (company_id, code) DO NOTHING;
      END LOOP;
    END LOOP;

    -- 2b. Add 2 extra categories + 2 sub-categories per category
    FOR v_c IN SELECT * FROM jsonb_array_elements(v_s->'extra_cats') LOOP
      INSERT INTO app.categories (company_id, code, name, is_active)
      VALUES (v_comp_id, v_c->>'code', v_c->>'name', true)
      ON CONFLICT (company_id, code) DO NOTHING;
    END LOOP;

    FOR v_cat IN SELECT id, code, name FROM app.categories WHERE company_id = v_comp_id AND is_active = true LOOP
      INSERT INTO app.sub_categories (company_id, category_id, code, name, is_active)
      VALUES
        (v_comp_id, v_cat.id, v_cat.code || '-STD', 'Standard ' || v_cat.name, true),
        (v_comp_id, v_cat.id, v_cat.code || '-PRO', 'Premium ' || v_cat.name, true)
      ON CONFLICT (company_id, category_id, code) DO NOTHING;
    END LOOP;

    -- 2c. Gather distribution arrays
    SELECT array_agg(l.id ORDER BY l.code), array_agg(l.branch_id ORDER BY l.code)
      INTO v_loc_ids, v_branch_ids
      FROM app.locations l
     WHERE l.company_id = v_comp_id AND l.parent_id IS NOT NULL AND l.is_active = true;

    SELECT array_agg(sc.category_id ORDER BY sc.code), array_agg(sc.id ORDER BY sc.code)
      INTO v_cat_ids, v_subcat_ids
      FROM app.sub_categories sc
     WHERE sc.company_id = v_comp_id AND sc.is_active = true;

    SELECT array_agg(id ORDER BY code) INTO v_cc_ids FROM app.cost_centres WHERE company_id = v_comp_id AND is_active = true;
    SELECT id INTO v_mfg_id FROM app.manufacturers WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;
    SELECT id INTO v_mdl_id FROM app.models WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;
    SELECT array_agg(x) INTO v_names FROM jsonb_array_elements_text(v_s->'names') AS x;

    SELECT count(*)::int INTO v_existing FROM app.assets WHERE company_id = v_comp_id AND is_active = true;
    v_need := GREATEST(0, v_target - v_existing);

    IF v_need > 0 AND array_length(v_loc_ids, 1) > 0 AND array_length(v_subcat_ids, 1) > 0 THEN
      INSERT INTO app.assets (
        company_id, asset_code, name, category_id, sub_category_id, manufacturer_id, model_id,
        branch_id, location_id, location_path, cost_centre_id, serial_number, udi_code,
        status, condition, tag_state, barcode_value, qr_value, tracking_mode,
        risk_tier, ownership_mode, sanitization_status,
        purchase_date, cost, currency, warranty_end, amc_end, next_calibration_due,
        usage_count, total_usage_minutes, last_used_at,
        is_active, created_by, updated_by
      )
      SELECT
        v_comp_id,
        v_prefix || '-A' || lpad(g::text, 4, '0'),
        v_names[1 + (g % array_length(v_names, 1))] || ' #' || lpad(g::text, 4, '0'),
        v_cat_ids[1 + (g % array_length(v_cat_ids, 1))],
        v_subcat_ids[1 + (g % array_length(v_subcat_ids, 1))],
        v_mfg_id,
        v_mdl_id,
        v_branch_ids[1 + (g % array_length(v_loc_ids, 1))],
        v_loc_ids[1 + (g % array_length(v_loc_ids, 1))],
        'root'::ltree, -- auto-synced by trg_assets_sync_location_path
        CASE WHEN array_length(v_cc_ids, 1) > 0 THEN v_cc_ids[1 + (g % array_length(v_cc_ids, 1))] ELSE NULL END,
        'SN-' || v_prefix || '-' || lpad((10000 + g)::text, 5, '0'),
        'UDI-' || v_prefix || '-' || lpad(g::text, 5, '0'),
        (ARRAY['in_use','in_use','in_use','in_store','under_maintenance','checked_out'])[1 + (g % 6)],
        (ARRAY['excellent','good','good','fair','poor'])[1 + (g % 5)],
        (CASE WHEN g % 10 = 0 THEN 'tagged' ELSE 'not_tagged' END)::app.tag_state,
        'BC-' || v_prefix || '-A' || lpad(g::text, 4, '0'),
        'QR-' || v_prefix || '-A' || lpad(g::text, 4, '0'),
        (ARRAY['qr_barcode','qr_barcode','qr_barcode','qr_barcode','qr_barcode','qr_barcode','qr_barcode','tagless','tagless','rfid'])[1 + (g % 10)],
        (ARRAY['life_support','critical','critical','critical','general','general','general','general','general','general'])[1 + (g % 10)],
        (ARRAY['owned','owned','owned','owned','leased','demo','consignment'])[1 + (g % 7)],
        (ARRAY['ready','ready','in_use','in_use','in_use','needs_sanitization','in_sterilization','quarantined'])[1 + (g % 8)],
        current_date - (30 + (g % 900)),
        (500 + ((g * 73) % 45000))::numeric(18,2),
        'USD',
        current_date + ((g % 420) - 30),
        current_date + ((g % 240) - 15),
        CASE WHEN g % 4 = 0 THEN current_date + ((g % 220) - 18) ELSE NULL END,
        (g % 180),
        (g % 180) * 90,
        CASE WHEN g % 9 = 0 THEN now() - interval '45 days' ELSE now() - make_interval(days => (g % 14)) END,
        true,
        v_admin_id,
        v_admin_id
      FROM generate_series(1, v_need) AS g
      ON CONFLICT (company_id, asset_code) DO NOTHING;
    END IF;

    -- 2d. Refresh expected_asset_count on every location
    UPDATE app.locations l
       SET expected_asset_count = (
         SELECT count(*)::int FROM app.assets a
          WHERE a.company_id = v_comp_id AND a.location_id = l.id AND a.is_active = true
       )
     WHERE l.company_id = v_comp_id;
  END LOOP;
END $$;
