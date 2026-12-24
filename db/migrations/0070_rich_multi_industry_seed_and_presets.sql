-- ============================================================================
-- Migration 0070: Rich Per-Industry Seed Data & Zero-Code Industry Presets
--   for all 10 multi-industry demo organizations.
-- 100% additive & idempotent. Never touches Al Noor Holdings LLC (ACME-UAE).
-- ============================================================================

DO $$
DECLARE
  v_presets jsonb := '[
    {
      "code": "HEALTH",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Coverage & Calibration",
        "profileTitle": "Clinical & Compliance Profile",
        "idLabel": "UDI / Device ID",
        "readinessLabel": "Sanitization / Readiness",
        "standardRef": "NABH / ISO 17025",
        "certPlaceholder": "NABH-CAL-2026-999",
        "pdfTitle": "Equipment History Card (NABH / JCI Compliance)",
        "signoffLeft": "Biomedical Engineer Signature",
        "signoffRight": "Quality / NABH Officer Signature",
        "riskLabels": { "life_support": "Life-Support (Class III)", "critical": "Critical (Class II)", "general": "General (Class I)" },
        "readinessLabels": { "ready": "Ready / Clean", "in_use": "In Use", "needs_sanitization": "Needs Sanitization", "in_sterilization": "In Sterilization", "quarantined": "Quarantined" }
      },
      "employees": [
        { "code": "EMP-MED-01", "name": "Dr. Ananya Rao", "title": "Chief Intensivist (ICU)", "email": "ananya.rao@xyz-medical.demo" },
        { "code": "EMP-MED-02", "name": "R. Sundaram", "title": "Senior Biomedical Engineer", "email": "sundaram.bme@xyz-medical.demo" },
        { "code": "EMP-MED-03", "name": "Nurse Meera Nair", "title": "OT Nursing Supervisor", "email": "meera.ot@xyz-medical.demo" }
      ],
      "vendors": [
        { "code": "VND-MED-01", "name": "Drager Medical Systems", "service": true },
        { "code": "VND-MED-02", "name": "GE HealthCare Imaging", "service": true },
        { "code": "VND-MED-03", "name": "MedCert BioLabs (NABL)", "service": true }
      ],
      "maint": [
        { "asset": "MED-VENT-001", "kind": "preventive", "days_ago": 45, "cost": 480, "note": "Replaced HEPA expiratory filter and tested backup battery." },
        { "asset": "MED-CT-005", "kind": "amc_visit", "days_ago": 20, "cost": 0, "note": "Quarterly QA phantom verification and detector alignment check." }
      ],
      "issues": [
        { "asset": "MED-ANES-006", "type": "damaged", "note": "Flow sensor reading drift noticed during pre-op check." },
        { "asset": "MED-DEF-003", "type": "label_missing", "note": "Asset QR sticker peeling near handle grip." }
      ],
      "checkouts": [
        { "asset": "MED-PMP-004", "emp": "EMP-MED-03", "status": "checked_out", "days_ago": 3, "note": "Assigned to OT-1 surgical recovery." },
        { "asset": "MED-DEF-003", "emp": "EMP-MED-01", "status": "returned", "days_ago": 14, "note": "Rapid response transfer drill." }
      ],
      "usage": [
        { "asset": "MED-VENT-001", "emp": "EMP-MED-01", "mins": 420, "meter": 1842, "unit": "hrs", "purpose": "ICU Bed 4 respiratory support" },
        { "asset": "MED-CT-005", "emp": "EMP-MED-02", "mins": 180, "meter": 3420, "unit": "scans", "purpose": "Evening trauma contrast scans" }
      ],
      "contracts": [],
      "calibrations": []
    },
    {
      "code": "MFG",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Service & Calibration",
        "profileTitle": "Equipment & Safety Profile",
        "idLabel": "Machine Tag / Serial ID",
        "readinessLabel": "Machine Readiness",
        "standardRef": "ISO 9001 / ISO 17025",
        "certPlaceholder": "ISO-CAL-2026-401",
        "pdfTitle": "Machine History & Calibration Card (ISO 9001)",
        "signoffLeft": "Maintenance Engineer Signature",
        "signoffRight": "Plant Quality Lead Signature",
        "riskLabels": { "life_support": "Safety-Critical (Class A)", "critical": "Production-Critical (Class B)", "general": "Standard Tooling (Class C)" },
        "readinessLabels": { "ready": "Operational", "in_use": "In Production", "needs_sanitization": "Needs Servicing", "in_sterilization": "Lockout / Tagout", "quarantined": "Quarantined" }
      },
      "employees": [
        { "code": "EMP-MFG-01", "name": "Senthil Kumar", "title": "CNC Floor Supervisor", "email": "senthil@titan-mfg.demo" },
        { "code": "EMP-MFG-02", "name": "Deepak Verma", "title": "Metrology & QA Lead", "email": "deepak.qa@titan-mfg.demo" },
        { "code": "EMP-MFG-03", "name": "Arun Prasad", "title": "Maintenance Engineer", "email": "arun.maint@titan-mfg.demo" }
      ],
      "vendors": [
        { "code": "VND-MFG-01", "name": "Haas Automation India", "service": true },
        { "code": "VND-MFG-02", "name": "Mitutoyo Metrology Labs", "service": true },
        { "code": "VND-MFG-03", "name": "Toyota Material Handling", "service": true }
      ],
      "maint": [
        { "asset": "MFG-CNC-001", "kind": "preventive", "days_ago": 30, "cost": 1250, "note": "Spindle lubrication, coolant flush & axis backlash check." },
        { "asset": "MFG-CMM-003", "kind": "calibration", "days_ago": 60, "cost": 890, "note": "Probe tip qualification and laser interferometer check." }
      ],
      "issues": [
        { "asset": "MFG-FLT-002", "type": "damaged", "note": "Hydraulic hose weeping near mast tilt cylinder." }
      ],
      "checkouts": [
        { "asset": "MFG-TRQ-004", "emp": "EMP-MFG-02", "status": "checked_out", "days_ago": 2, "note": "Shift-B torque audit on Assembly Line A." },
        { "asset": "MFG-FLT-002", "emp": "EMP-MFG-01", "status": "returned", "days_ago": 9, "note": "Unloaded raw aluminum billets at Bay 1." }
      ],
      "usage": [
        { "asset": "MFG-CNC-001", "emp": "EMP-MFG-01", "mins": 540, "meter": 4120, "unit": "hrs", "purpose": "Batch #88 aerospace flange milling" },
        { "asset": "MFG-CMP-005", "emp": "EMP-MFG-03", "mins": 600, "meter": 9180, "unit": "hrs", "purpose": "Plant air manifold pressurization" }
      ],
      "contracts": [
        { "asset": "MFG-CNC-001", "type": "amc", "num": "AMC-MFG-2026-01", "vendor": "Haas Automation India", "scope": "Preventive visits, spindle diagnostics & PLC firmware", "days_left": 24, "cost": 5400, "sla_h": 8, "uptime": 97.5 },
        { "asset": "MFG-CMM-003", "type": "calibration", "num": "CAL-MFG-2026-02", "vendor": "Mitutoyo Metrology Labs", "scope": "Annual ISO 17025 volumetric calibration", "days_left": 52, "cost": 2900, "sla_h": 24, "uptime": 99.0 },
        { "asset": "MFG-FLT-002", "type": "insurance", "num": "INS-MFG-2026-03", "vendor": "Toyota Material Handling", "scope": "Comprehensive machinery & operator liability cover", "days_left": 140, "cost": 1400, "sla_h": 12, "uptime": 98.0 }
      ],
      "calibrations": [
        { "asset": "MFG-TRQ-004", "risk": "life_support", "sanit": "quarantined", "interval": 180, "days_due": -8, "cert": "ISO-CAL-2026-201", "by": "Deepak Verma", "lab": "Mitutoyo Metrology Labs", "note": "Torque transducer overdue for re-certification." },
        { "asset": "MFG-CMM-003", "risk": "critical", "sanit": "ready", "interval": 365, "days_due": 19, "cert": "ISO-CAL-2026-202", "by": "R. Iyer (Lab)", "lab": "Mitutoyo Metrology Labs", "note": "Volumetric error within 1.8 micron tolerance." },
        { "asset": "MFG-CNC-001", "risk": "critical", "sanit": "in_use", "interval": 180, "days_due": 112, "cert": "ISO-CAL-2026-203", "by": "Arun Prasad", "lab": "Haas Automation India", "note": "Runout and squareness verified." }
      ]
    },
    {
      "code": "CORPIT",
      "modules": { "rfid_hardware": false, "calibration_compliance": false, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Warranty & IT Compliance",
        "profileTitle": "IT Asset & Compliance Profile",
        "idLabel": "MDM / Asset Tag ID",
        "readinessLabel": "Device Readiness",
        "standardRef": "ISO 27001 / SOC 2",
        "certPlaceholder": "MDM-AUD-2026-101",
        "pdfTitle": "IT Asset Lifecycle & Compliance Card (ISO 27001)",
        "signoffLeft": "IT Administrator Signature",
        "signoffRight": "Security / Compliance Officer Signature",
        "riskLabels": { "life_support": "Business-Critical (Tier 1)", "critical": "Core Infrastructure (Tier 2)", "general": "Standard Endpoint (Tier 3)" },
        "readinessLabels": { "ready": "Ready to Deploy", "in_use": "Assigned / Active", "needs_sanitization": "Needs Wipe / Re-image", "in_sterilization": "Security Patching", "quarantined": "Quarantined / Hold" }
      },
      "employees": [
        { "code": "EMP-OCS-01", "name": "Karthik Subramanian", "title": "Principal Architect", "email": "karthik@oclock-software.demo" },
        { "code": "EMP-OCS-02", "name": "Divya Krishnan", "title": "Lead Product Designer", "email": "divya@oclock-software.demo" },
        { "code": "EMP-OCS-03", "name": "Praveen Raj", "title": "IT & DevOps Administrator", "email": "praveen.it@oclock-software.demo" }
      ],
      "vendors": [
        { "code": "VND-OCS-01", "name": "Apple Business Solutions", "service": true },
        { "code": "VND-OCS-02", "name": "Dell Technologies Enterprise", "service": true },
        { "code": "VND-OCS-03", "name": "Cisco Smart Net Support", "service": true }
      ],
      "maint": [
        { "asset": "IT-SRV-003", "kind": "preventive", "days_ago": 18, "cost": 320, "note": "BIOS update, RAID battery check and dust clean." },
        { "asset": "IT-SW-002", "kind": "inspection", "days_ago": 35, "cost": 0, "note": "IOS XE security patch rollout and port audit." }
      ],
      "issues": [
        { "asset": "IT-PRJ-004", "type": "other", "note": "HDMI auto-switching intermittent in Executive Boardroom." },
        { "asset": "IT-MBP-001", "type": "label_missing", "note": "Bottom chassis QR sticker worn off." }
      ],
      "checkouts": [
        { "asset": "IT-MBP-001", "emp": "EMP-OCS-01", "status": "checked_out", "days_ago": 42, "note": "Primary engineering workstation — AppleCare+ active." },
        { "asset": "IT-VID-005", "emp": "EMP-OCS-02", "status": "returned", "days_ago": 6, "note": "Client design workshop demo." }
      ],
      "usage": [
        { "asset": "IT-PRJ-004", "emp": "EMP-OCS-02", "mins": 150, "meter": 612, "unit": "hrs", "purpose": "Q4 Product Roadmap Review" },
        { "asset": "IT-VID-005", "emp": "EMP-OCS-03", "mins": 90, "meter": 188, "unit": "hrs", "purpose": "Remote engineering standup" }
      ],
      "contracts": [
        { "asset": "IT-MBP-001", "type": "warranty", "num": "APC-OCS-2026-01", "vendor": "Apple Business Solutions", "scope": "AppleCare+ for Enterprise with accidental damage & loaner", "days_left": 210, "cost": 399, "sla_h": 24, "uptime": 99.5 },
        { "asset": "IT-SRV-003", "type": "amc", "num": "PRO-OCS-2026-02", "vendor": "Dell Technologies Enterprise", "scope": "ProSupport Plus 4-hour onsite hardware replacement", "days_left": 27, "cost": 1850, "sla_h": 4, "uptime": 99.9 },
        { "asset": "IT-SW-002", "type": "cmc", "num": "SNET-OCS-2026-03", "vendor": "Cisco Smart Net Support", "scope": "24x7 TAC, advance RMA & IOS security advisories", "days_left": 64, "cost": 1120, "sla_h": 4, "uptime": 99.9 }
      ],
      "calibrations": [
        { "asset": "IT-SW-002", "risk": "life_support", "sanit": "in_use", "interval": 180, "days_due": 48, "cert": "SOC2-NET-2026-01", "by": "Praveen Raj", "lab": "OClock InfoSec Team", "note": "Firewall ACL, SNMPv3 & firmware hardening verified." },
        { "asset": "IT-SRV-003", "risk": "life_support", "sanit": "in_use", "interval": 180, "days_due": 15, "cert": "SOC2-SRV-2026-02", "by": "Praveen Raj", "lab": "OClock InfoSec Team", "note": "Disk encryption, backup restore drill due soon." },
        { "asset": "IT-MBP-001", "risk": "critical", "sanit": "in_use", "interval": 365, "days_due": 195, "cert": "MDM-EUC-2026-03", "by": "Praveen Raj", "lab": "OClock IT Desk", "note": "FileVault & MDM enrollment verified compliant." }
      ]
    },
    {
      "code": "HOSP",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": false, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "AMC & Safety Checks",
        "profileTitle": "Facility & Safety Profile",
        "idLabel": "Property Asset Tag",
        "readinessLabel": "Asset Readiness",
        "standardRef": "ISO 22000 / HACCP",
        "certPlaceholder": "HACCP-2026-301",
        "pdfTitle": "Hospitality Equipment History Card (HACCP / Safety)",
        "signoffLeft": "Chief Engineer Signature",
        "signoffRight": "Quality & Hygiene Officer Signature",
        "riskLabels": { "life_support": "Guest-Safety Critical", "critical": "Operations-Critical", "general": "Standard Fixture" },
        "readinessLabels": { "ready": "Service Ready", "in_use": "In Operation", "needs_sanitization": "Needs Deep Clean", "in_sterilization": "In Servicing", "quarantined": "Out of Order" }
      },
      "employees": [
        { "code": "EMP-HSP-01", "name": "Chef Marco Bellini", "title": "Executive Chef", "email": "marco@meridian-hotels.demo" },
        { "code": "EMP-HSP-02", "name": "Samir Patel", "title": "Chief Facility Engineer", "email": "samir@meridian-hotels.demo" },
        { "code": "EMP-HSP-03", "name": "Grace Lin", "title": "Banquet Operations Lead", "email": "grace@meridian-hotels.demo" }
      ],
      "vendors": [
        { "code": "VND-HSP-01", "name": "Trane Commercial HVAC", "service": true },
        { "code": "VND-HSP-02", "name": "Rational Kitchen Care", "service": true }
      ],
      "maint": [
        { "asset": "HSP-CHL-002", "kind": "amc_visit", "days_ago": 22, "cost": 0, "note": "Condenser coil descaling and refrigerant pressure check." },
        { "asset": "HSP-OVN-001", "kind": "preventive", "days_ago": 40, "cost": 390, "note": "Door gasket replaced and steam generator descaled." }
      ],
      "issues": [
        { "asset": "HSP-DSH-003", "type": "damaged", "note": "Rinse temperature probe reading 4C below setpoint." }
      ],
      "checkouts": [
        { "asset": "HSP-AUD-004", "emp": "EMP-HSP-03", "status": "checked_out", "days_ago": 1, "note": "Corporate gala dinner in Grand Ballroom." }
      ],
      "usage": [
        { "asset": "HSP-OVN-001", "emp": "EMP-HSP-01", "mins": 480, "meter": 2840, "unit": "hrs", "purpose": "Breakfast & banquet prep service" }
      ],
      "contracts": [
        { "asset": "HSP-CHL-002", "type": "cmc", "num": "CMC-HSP-2026-01", "vendor": "Trane Commercial HVAC", "scope": "24x7 chiller plant coverage, compressor & controls", "days_left": 19, "cost": 14800, "sla_h": 4, "uptime": 99.0 },
        { "asset": "HSP-OVN-001", "type": "amc", "num": "AMC-HSP-2026-02", "vendor": "Rational Kitchen Care", "scope": "Quarterly descaling, gasket kits & HACCP calibration", "days_left": 72, "cost": 1950, "sla_h": 12, "uptime": 98.0 }
      ],
      "calibrations": [
        { "asset": "HSP-DSH-003", "risk": "critical", "sanit": "needs_sanitization", "interval": 180, "days_due": -4, "cert": "HACCP-2026-301", "by": "Samir Patel", "lab": "Hospitality Hygiene QA", "note": "High-temp sanitizer thermostat check overdue." },
        { "asset": "HSP-OVN-001", "risk": "critical", "sanit": "ready", "interval": 180, "days_due": 62, "cert": "HACCP-2026-302", "by": "Rational Tech", "lab": "Rational Kitchen Care", "note": "Core probe accuracy within +/-0.5C." }
      ]
    },
    {
      "code": "EDU",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Warranty & Lab Checks",
        "profileTitle": "Academic Equipment Profile",
        "idLabel": "Campus Asset Tag",
        "readinessLabel": "Lab Readiness",
        "standardRef": "ISO / IEC 17025 (Academic)",
        "certPlaceholder": "LAB-CAL-2026-501",
        "pdfTitle": "University Lab Equipment History Card",
        "signoffLeft": "Lab Technician Signature",
        "signoffRight": "Department Head Signature",
        "riskLabels": { "life_support": "High-Value / Precision", "critical": "Core Lab Equipment", "general": "Classroom Asset" },
        "readinessLabels": { "ready": "Available for Lab", "in_use": "In Class / Research", "needs_sanitization": "Needs Reset", "in_sterilization": "Under Calibration", "quarantined": "Out of Service" }
      },
      "employees": [
        { "code": "EMP-EDU-01", "name": "Dr. Sarah Matthew", "title": "Biotech Lab Director", "email": "sarah.bio@stxavier-edu.demo" },
        { "code": "EMP-EDU-02", "name": "Vinod Kumar", "title": "Robotics Lab Engineer", "email": "vinod.rob@stxavier-edu.demo" },
        { "code": "EMP-EDU-03", "name": "Hannah George", "title": "AV & Campus IT Lead", "email": "hannah.av@stxavier-edu.demo" }
      ],
      "vendors": [
        { "code": "VND-EDU-01", "name": "Carl Zeiss Microscopy", "service": true },
        { "code": "VND-EDU-02", "name": "Universal Robots Edu", "service": true }
      ],
      "maint": [
        { "asset": "EDU-MIC-001", "kind": "calibration", "days_ago": 50, "cost": 650, "note": "Objective lens optical alignment and stage cleaning." },
        { "asset": "EDU-3DP-002", "kind": "preventive", "days_ago": 15, "cost": 180, "note": "Nozzle swap, bed leveling & feeder tension reset." }
      ],
      "issues": [
        { "asset": "EDU-OSC-004", "type": "other", "note": "Channel 2 probe clip missing after semester exam." }
      ],
      "checkouts": [
        { "asset": "EDU-OSC-004", "emp": "EMP-EDU-02", "status": "checked_out", "days_ago": 5, "note": "Senior robotics capstone testing." }
      ],
      "usage": [
        { "asset": "EDU-ARM-005", "emp": "EMP-EDU-02", "mins": 240, "meter": 510, "unit": "hrs", "purpose": "ME-402 kinematics lab session" }
      ],
      "contracts": [
        { "asset": "EDU-MIC-001", "type": "amc", "num": "AMC-EDU-2026-01", "vendor": "Carl Zeiss Microscopy", "scope": "Annual optical cleaning, lamp & stage calibration", "days_left": 28, "cost": 2200, "sla_h": 24, "uptime": 98.0 },
        { "asset": "EDU-ARM-005", "type": "warranty", "num": "WRN-EDU-2026-02", "vendor": "Universal Robots Edu", "scope": "Academic robotics controller & joint warranty", "days_left": 115, "cost": 0, "sla_h": 48, "uptime": 97.0 }
      ],
      "calibrations": [
        { "asset": "EDU-MIC-001", "risk": "life_support", "sanit": "ready", "interval": 365, "days_due": 22, "cert": "LAB-CAL-2026-501", "by": "Zeiss Engineer", "lab": "Carl Zeiss Microscopy", "note": "Fluorescence filter alignment verified." },
        { "asset": "EDU-OSC-004", "risk": "critical", "sanit": "in_use", "interval": 365, "days_due": 160, "cert": "LAB-CAL-2026-502", "by": "Vinod Kumar", "lab": "Campus Calibration Cell", "note": "Voltage & timebase accuracy verified." }
      ]
    },
    {
      "code": "LOG",
      "modules": { "rfid_hardware": true, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Fleet Service & Cold-Chain",
        "profileTitle": "Fleet & Cold-Chain Profile",
        "idLabel": "Fleet / Logger Serial",
        "readinessLabel": "Fleet Readiness",
        "standardRef": "GDP / ISO 17025",
        "certPlaceholder": "GDP-CAL-2026-601",
        "pdfTitle": "Warehouse & Cold-Chain Equipment History Card",
        "signoffLeft": "Fleet Maintenance Lead Signature",
        "signoffRight": "Warehouse Operations Manager Signature",
        "riskLabels": { "life_support": "Cold-Chain Critical", "critical": "Material Handling", "general": "Dock Equipment" },
        "readinessLabels": { "ready": "Ready for Shift", "in_use": "Active on Floor", "needs_sanitization": "Needs Charging / Check", "in_sterilization": "In Workshop", "quarantined": "Grounded / Hold" }
      },
      "employees": [
        { "code": "EMP-LOG-01", "name": "Omar Farooq", "title": "Warehouse Shift Manager", "email": "omar@swiftport-log.demo" },
        { "code": "EMP-LOG-02", "name": "Ravi Shankar", "title": "Cold-Chain QA Lead", "email": "ravi.qa@swiftport-log.demo" },
        { "code": "EMP-LOG-03", "name": "Hassan Ali", "title": "MHE Fleet Technician", "email": "hassan@swiftport-log.demo" }
      ],
      "vendors": [
        { "code": "VND-LOG-01", "name": "Jungheinrich Lift Service", "service": true },
        { "code": "VND-LOG-02", "name": "Testo Thermal Solutions", "service": true }
      ],
      "maint": [
        { "asset": "LOG-RCH-001", "kind": "preventive", "days_ago": 28, "cost": 720, "note": "Mast chain tension, brake pads & Li-ion battery health check." },
        { "asset": "LOG-PRT-004", "kind": "inspection", "days_ago": 14, "cost": 110, "note": "Thermal printhead cleaned and platen roller checked." }
      ],
      "issues": [
        { "asset": "LOG-PLT-002", "type": "damaged", "note": "Right wheel caster bearing noise reported on Dock 2." }
      ],
      "checkouts": [
        { "asset": "LOG-RCH-001", "emp": "EMP-LOG-01", "status": "checked_out", "days_ago": 1, "note": "Morning high-bay putaway shift." }
      ],
      "usage": [
        { "asset": "LOG-RCH-001", "emp": "EMP-LOG-01", "mins": 480, "meter": 1655, "unit": "hrs", "purpose": "Aisle B pallet picking" }
      ],
      "contracts": [
        { "asset": "LOG-RCH-001", "type": "lease", "num": "LSE-LOG-2026-01", "vendor": "Jungheinrich Lift Service", "scope": "Full-service forklift fleet lease with PM & tires", "days_left": 25, "cost": 6800, "sla_h": 6, "uptime": 98.5 },
        { "asset": "LOG-TMP-003", "type": "calibration", "num": "CAL-LOG-2026-02", "vendor": "Testo Thermal Solutions", "scope": "GDP cold-chain sensor calibration certificate", "days_left": 48, "cost": 350, "sla_h": 24, "uptime": 99.5 }
      ],
      "calibrations": [
        { "asset": "LOG-TMP-003", "risk": "life_support", "sanit": "quarantined", "interval": 180, "days_due": -5, "cert": "GDP-CAL-2026-601", "by": "Ravi Shankar", "lab": "Testo Thermal Solutions", "note": "Cold storage logger overdue for -18C verification." },
        { "asset": "LOG-RCH-001", "risk": "critical", "sanit": "in_use", "interval": 180, "days_due": 90, "cert": "MHE-SAF-2026-602", "by": "Hassan Ali", "lab": "Jungheinrich Lift Service", "note": "Load backrest & safety brake certification passed." }
      ]
    },
    {
      "code": "CONST",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Service & Safety Certs",
        "profileTitle": "Heavy Equipment Profile",
        "idLabel": "Fleet / Chassis ID",
        "readinessLabel": "Site Readiness",
        "standardRef": "OSHA / ISO 9001",
        "certPlaceholder": "SITE-CERT-2026-701",
        "pdfTitle": "Site Equipment Inspection & Service Card",
        "signoffLeft": "Site Plant Engineer Signature",
        "signoffRight": "HSE Safety Officer Signature",
        "riskLabels": { "life_support": "Safety-Critical Plant", "critical": "Core Site Machinery", "general": "Field Tool" },
        "readinessLabels": { "ready": "Yard Ready", "in_use": "Deployed on Site", "needs_sanitization": "Needs Inspection", "in_sterilization": "In Workshop", "quarantined": "Tagged Out (Unsafe)" }
      },
      "employees": [
        { "code": "EMP-CST-01", "name": "Mahesh Nair", "title": "Site Equipment Manager", "email": "mahesh@apex-const.demo" },
        { "code": "EMP-CST-02", "name": "Sanjay Joshi", "title": "Lead Land Surveyor", "email": "sanjay@apex-const.demo" },
        { "code": "EMP-CST-03", "name": "Imran Sheikh", "title": "HSE Safety Officer", "email": "imran@apex-const.demo" }
      ],
      "vendors": [
        { "code": "VND-CST-01", "name": "Caterpillar Power Care", "service": true },
        { "code": "VND-CST-02", "name": "Leica Geosystems", "service": true }
      ],
      "maint": [
        { "asset": "CST-GEN-001", "kind": "preventive", "days_ago": 32, "cost": 940, "note": "500-hr engine oil, fuel filter & load bank test." }
      ],
      "issues": [
        { "asset": "CST-BRK-003", "type": "damaged", "note": "Chuck retainer sleeve worn during concrete demolition." }
      ],
      "checkouts": [
        { "asset": "CST-TOT-002", "emp": "EMP-CST-02", "status": "checked_out", "days_ago": 4, "note": "Pier alignment survey — Metro Package 2." },
        { "asset": "CST-THM-005", "emp": "EMP-CST-03", "status": "returned", "days_ago": 11, "note": "Switchgear thermal inspection." }
      ],
      "usage": [
        { "asset": "CST-GEN-001", "emp": "EMP-CST-01", "mins": 600, "meter": 2410, "unit": "hrs", "purpose": "Night shift tower crane power backup" }
      ],
      "contracts": [
        { "asset": "CST-GEN-001", "type": "amc", "num": "AMC-CST-2026-01", "vendor": "Caterpillar Power Care", "scope": "500-hr service intervals, emergency diesel tech dispatch", "days_left": 21, "cost": 3600, "sla_h": 6, "uptime": 98.0 },
        { "asset": "CST-TOT-002", "type": "calibration", "num": "CAL-CST-2026-02", "vendor": "Leica Geosystems", "scope": "Optical prism & angular calibration", "days_left": 88, "cost": 1200, "sla_h": 24, "uptime": 99.0 }
      ],
      "calibrations": [
        { "asset": "CST-TOT-002", "risk": "life_support", "sanit": "in_use", "interval": 180, "days_due": 28, "cert": "SITE-CERT-2026-701", "by": "Sanjay Joshi", "lab": "Leica Geosystems", "note": "EDM baseline check due within 30 days." }
      ]
    },
    {
      "code": "PHARMA",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "GMP & Calibration",
        "profileTitle": "GxP & Analytical Profile",
        "idLabel": "GxP Instrument ID",
        "readinessLabel": "Cleanroom Readiness",
        "standardRef": "21 CFR Part 11 / ISO 17025",
        "certPlaceholder": "GLP-CAL-2026-801",
        "pdfTitle": "Analytical Instrument History Card (GMP / GLP)",
        "signoffLeft": "Lab Calibration Specialist Signature",
        "signoffRight": "QA / Compliance Head Signature",
        "riskLabels": { "life_support": "GxP Critical (High)", "critical": "Analytical (Medium)", "general": "Support Lab (Low)" },
        "readinessLabels": { "ready": "Qualified & Ready", "in_use": "In Assay Run", "needs_sanitization": "Needs Decontamination", "in_sterilization": "IQ/OQ Qualification", "quarantined": "Out of Calibration" }
      },
      "employees": [
        { "code": "EMP-PHR-01", "name": "Dr. Nandini Iyer", "title": "Analytical Chemistry Lead", "email": "nandini@biogenix-lab.demo" },
        { "code": "EMP-PHR-02", "name": "Suresh Babu", "title": "QA & GLP Compliance Officer", "email": "suresh.qa@biogenix-lab.demo" }
      ],
      "vendors": [
        { "code": "VND-PHR-01", "name": "Agilent Technologies", "service": true },
        { "code": "VND-PHR-02", "name": "Thermo Fisher Scientific", "service": true }
      ],
      "maint": [
        { "asset": "PHR-HPL-001", "kind": "calibration", "days_ago": 42, "cost": 1800, "note": "OQ/PQ wavelength accuracy & pump flow rate qualification." }
      ],
      "issues": [
        { "asset": "PHR-FRZ-002", "type": "other", "note": "Door frost buildup slightly elevating seal alarm count." }
      ],
      "checkouts": [
        { "asset": "PHR-BAL-005", "emp": "EMP-PHR-01", "status": "checked_out", "days_ago": 10, "note": "Assigned to Formulation Assay Suite." }
      ],
      "usage": [
        { "asset": "PHR-HPL-001", "emp": "EMP-PHR-01", "mins": 360, "meter": 1240, "unit": "runs", "purpose": "Stability batch assay panel" }
      ],
      "contracts": [
        { "asset": "PHR-HPL-001", "type": "cmc", "num": "CMC-PHR-2026-01", "vendor": "Agilent Technologies", "scope": "Enterprise OQ/PQ, detector lamps & seal kits", "days_left": 14, "cost": 7900, "sla_h": 4, "uptime": 99.2 },
        { "asset": "PHR-FRZ-002", "type": "amc", "num": "AMC-PHR-2026-02", "vendor": "Thermo Fisher Scientific", "scope": "Cascade compressor PM & LN2 backup test", "days_left": 65, "cost": 2100, "sla_h": 6, "uptime": 99.8 }
      ],
      "calibrations": [
        { "asset": "PHR-BAL-005", "risk": "life_support", "sanit": "quarantined", "interval": 90, "days_due": -3, "cert": "GLP-CAL-2026-801", "by": "Suresh Babu", "lab": "NABL Mass Metrology", "note": "Daily weight verification overdue." },
        { "asset": "PHR-HPL-001", "risk": "life_support", "sanit": "in_use", "interval": 180, "days_due": 128, "cert": "GLP-CAL-2026-802", "by": "Agilent Field Eng", "lab": "Agilent Technologies", "note": "Gradient accuracy & carryover passed." }
      ]
    },
    {
      "code": "RETAIL",
      "modules": { "rfid_hardware": true, "calibration_compliance": false, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": false, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Warranty & Store SLA",
        "profileTitle": "Store Hardware Profile",
        "idLabel": "Store Terminal ID",
        "readinessLabel": "Hardware Readiness",
        "standardRef": "PCI-DSS / OEM SLA",
        "certPlaceholder": "POS-CHK-2026-901",
        "pdfTitle": "Retail Store Hardware Lifecycle Card",
        "signoffLeft": "Store IT Support Signature",
        "signoffRight": "Store Operations Manager Signature",
        "riskLabels": { "life_support": "Checkout-Critical", "critical": "Store Infrastructure", "general": "Display / Fixture" },
        "readinessLabels": { "ready": "Counter Ready", "in_use": "Active on Floor", "needs_sanitization": "Needs Reset", "in_sterilization": "Firmware Update", "quarantined": "Defective / Swap" }
      },
      "employees": [
        { "code": "EMP-RTL-01", "name": "Laila Mansour", "title": "Flagship Store Manager", "email": "laila@lumina-retail.demo" },
        { "code": "EMP-RTL-02", "name": "Rohan Malhotra", "title": "Retail IT Support Engineer", "email": "rohan@lumina-retail.demo" }
      ],
      "vendors": [
        { "code": "VND-RTL-01", "name": "Toshiba Commerce Care", "service": true },
        { "code": "VND-RTL-02", "name": "Sensormatic Loss Prev.", "service": true }
      ],
      "maint": [
        { "asset": "RTL-POS-001", "kind": "preventive", "days_ago": 19, "cost": 140, "note": "Receipt printer cleaned & EMV terminal inspected." }
      ],
      "issues": [
        { "asset": "RTL-SCN-004", "type": "damaged", "note": "Trigger spring loose at Lane 3 checkout." }
      ],
      "checkouts": [
        { "asset": "RTL-MOB-005", "emp": "EMP-RTL-01", "status": "checked_out", "days_ago": 3, "note": "Floor stock replenishment & price checks." }
      ],
      "usage": [
        { "asset": "RTL-MOB-005", "emp": "EMP-RTL-01", "mins": 210, "meter": 840, "unit": "scans", "purpose": "Weekend apparel cycle count" }
      ],
      "contracts": [
        { "asset": "RTL-POS-001", "type": "amc", "num": "AMC-RTL-2026-01", "vendor": "Toshiba Commerce Care", "scope": "Next-business-day POS swap & OS patching", "days_left": 29, "cost": 680, "sla_h": 8, "uptime": 99.0 },
        { "asset": "RTL-EAS-003", "type": "amc", "num": "AMC-RTL-2026-02", "vendor": "Sensormatic Loss Prev.", "scope": "Bi-annual RF gate tuning & pedestal service", "days_left": 92, "cost": 920, "sla_h": 24, "uptime": 98.5 }
      ],
      "calibrations": [
        { "asset": "RTL-POS-001", "risk": "life_support", "sanit": "in_use", "interval": 180, "days_due": 26, "cert": "POS-CHK-2026-901", "by": "Rohan Malhotra", "lab": "Lumina Retail IT", "note": "PCI-DSS tamper inspection due soon." }
      ]
    },
    {
      "code": "ENERGY",
      "modules": { "rfid_hardware": false, "calibration_compliance": true, "amc_coverage_contracts": true, "sanitization_readiness": true, "usage_cost_per_use": true, "kits_and_accessories": true, "employee_self_verify": true },
      "terminology": {
        "complianceTabLabel": "Grid AMC & Testing",
        "profileTitle": "Power Asset & Safety Profile",
        "idLabel": "Substation / Asset ID",
        "readinessLabel": "Grid Readiness",
        "standardRef": "IEC 60076 / IEEE",
        "certPlaceholder": "PWR-TST-2026-001",
        "pdfTitle": "Substation & Energy Asset History Card (IEC)",
        "signoffLeft": "Electrical Test Engineer Signature",
        "signoffRight": "Grid Safety Officer Signature",
        "riskLabels": { "life_support": "Grid-Critical (HV)", "critical": "Backup / Inverter", "general": "Field Diagnostic" },
        "readinessLabels": { "ready": "Energized / Ready", "in_use": "Online Load", "needs_sanitization": "Needs Thermography", "in_sterilization": "Permit-to-Work", "quarantined": "Isolated / Fault" }
      },
      "employees": [
        { "code": "EMP-ENR-01", "name": "Ashok Pillai", "title": "Substation Chief Engineer", "email": "ashok@helios-energy.demo" },
        { "code": "EMP-ENR-02", "name": "Neha Kulkarni", "title": "HV Testing Specialist", "email": "neha@helios-energy.demo" }
      ],
      "vendors": [
        { "code": "VND-ENR-01", "name": "ABB Power Grids Service", "service": true },
        { "code": "VND-ENR-02", "name": "Eaton Critical Power", "service": true }
      ],
      "maint": [
        { "asset": "ENR-TRF-001", "kind": "inspection", "days_ago": 26, "cost": 1400, "note": "IR thermography scan of busbar lugs & tap changer." },
        { "asset": "ENR-UPS-003", "kind": "preventive", "days_ago": 52, "cost": 980, "note": "Battery impedance test across all 40 strings." }
      ],
      "issues": [
        { "asset": "ENR-INV-002", "type": "other", "note": "DC fan #2 RPM warning logged during peak solar load." }
      ],
      "checkouts": [
        { "asset": "ENR-CAM-004", "emp": "EMP-ENR-02", "status": "checked_out", "days_ago": 2, "note": "Weekly feeder thermal inspection route." }
      ],
      "usage": [
        { "asset": "ENR-MEG-005", "emp": "EMP-ENR-02", "mins": 120, "meter": 340, "unit": "tests", "purpose": "Cable insulation resistance tests at Sub-1" }
      ],
      "contracts": [
        { "asset": "ENR-TRF-001", "type": "cmc", "num": "CMC-ENR-2026-01", "vendor": "ABB Power Grids Service", "scope": "24x7 transformer diagnostics, relay testing & oil/DGA", "days_left": 16, "cost": 8900, "sla_h": 2, "uptime": 99.9 },
        { "asset": "ENR-UPS-003", "type": "amc", "num": "AMC-ENR-2026-02", "vendor": "Eaton Critical Power", "scope": "Quarterly battery string checks & capacitor replacement", "days_left": 58, "cost": 3200, "sla_h": 4, "uptime": 99.8 }
      ],
      "calibrations": [
        { "asset": "ENR-MEG-005", "risk": "critical", "sanit": "quarantined", "interval": 365, "days_due": -10, "cert": "PWR-TST-2026-001", "by": "Neha Kulkarni", "lab": "IEC HV Metrology Lab", "note": "Insulation tester overdue for annual calibration." },
        { "asset": "ENR-CAM-004", "risk": "critical", "sanit": "in_use", "interval": 365, "days_due": 110, "cert": "PWR-TST-2026-002", "by": "FLIR Service Center", "lab": "FLIR Systems", "note": "Radiometric blackbody accuracy verified." }
      ]
    }
  ]'::jsonb;
  v_p jsonb;
  v_comp_id uuid;
  v_branch_id uuid;
  v_admin_id uuid;
  v_loc_id uuid;
  v_emp jsonb;
  v_vnd jsonb;
  v_m jsonb;
  v_iss jsonb;
  v_co jsonb;
  v_u jsonb;
  v_ct jsonb;
  v_cal jsonb;
  v_asset_id uuid;
  v_emp_id uuid;
  v_vnd_id uuid;
  v_idx int;
BEGIN
  FOR v_p IN SELECT * FROM jsonb_array_elements(v_presets) LOOP
    SELECT id INTO v_comp_id FROM app.companies WHERE code = (v_p->>'code') LIMIT 1;
    IF v_comp_id IS NULL THEN
      CONTINUE;
    END IF;

    -- 1. Merge modules & terminology into industry_config (preserving existing demoOrder/name/colour/tagline)
    UPDATE app.companies
       SET industry_config = COALESCE(industry_config, '{}'::jsonb)
             || jsonb_build_object(
                  'modules', v_p->'modules',
                  'terminology', v_p->'terminology'
                )
     WHERE id = v_comp_id;

    SELECT id INTO v_branch_id FROM app.branches WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;
    SELECT id INTO v_admin_id FROM app.users WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;
    SELECT id INTO v_loc_id FROM app.locations WHERE company_id = v_comp_id AND parent_id IS NOT NULL ORDER BY created_at ASC LIMIT 1;
    IF v_admin_id IS NULL OR v_branch_id IS NULL THEN
      CONTINUE;
    END IF;

    -- 2. Employees
    FOR v_emp IN SELECT * FROM jsonb_array_elements(v_p->'employees') LOOP
      INSERT INTO app.employees (
        company_id, employee_code, full_name, branch_id, department_location_id, job_title, email, is_active, created_by, updated_by
      ) VALUES (
        v_comp_id, v_emp->>'code', v_emp->>'name', v_branch_id, v_loc_id, v_emp->>'title', v_emp->>'email', true, v_admin_id, v_admin_id
      )
      ON CONFLICT (company_id, employee_code) DO NOTHING;
    END LOOP;

    -- 3. Vendors
    FOR v_vnd IN SELECT * FROM jsonb_array_elements(v_p->'vendors') LOOP
      INSERT INTO app.vendors (
        company_id, code, name, is_service_provider, is_active, created_by, updated_by
      ) VALUES (
        v_comp_id, v_vnd->>'code', v_vnd->>'name', COALESCE((v_vnd->>'service')::boolean, true), true, v_admin_id, v_admin_id
      )
      ON CONFLICT (company_id, code) DO NOTHING;
    END LOOP;

    SELECT id INTO v_vnd_id FROM app.vendors WHERE company_id = v_comp_id ORDER BY created_at ASC LIMIT 1;

    -- 4. Maintenance Logs
    v_idx := 0;
    FOR v_m IN SELECT * FROM jsonb_array_elements(v_p->'maint') LOOP
      v_idx := v_idx + 1;
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_m->>'asset') LIMIT 1;
      IF v_asset_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM app.maintenance_logs WHERE company_id = v_comp_id AND asset_id = v_asset_id AND what_was_done = (v_m->>'note')
      ) THEN
        INSERT INTO app.maintenance_logs (
          company_id, asset_id, kind, performed_on, vendor_id, cost, currency, what_was_done, created_by, updated_by
        ) VALUES (
          v_comp_id, v_asset_id, (v_m->>'kind')::app.maintenance_kind,
          current_date - ((v_m->>'days_ago')::int), v_vnd_id,
          (v_m->>'cost')::numeric, 'USD', v_m->>'note', v_admin_id, v_admin_id
        );
      END IF;
    END LOOP;

    -- 5. Asset Issues
    v_idx := 0;
    FOR v_iss IN SELECT * FROM jsonb_array_elements(v_p->'issues') LOOP
      v_idx := v_idx + 1;
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_iss->>'asset') LIMIT 1;
      IF v_asset_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM app.asset_issues WHERE company_id = v_comp_id AND issue_code = (v_p->>'code') || '-ISS-' || lpad(v_idx::text, 3, '0')
      ) THEN
        INSERT INTO app.asset_issues (
          company_id, issue_code, asset_id, type, note, reported_by, location_id, status, created_by, updated_by
        ) VALUES (
          v_comp_id, (v_p->>'code') || '-ISS-' || lpad(v_idx::text, 3, '0'),
          v_asset_id, (v_iss->>'type')::app.issue_type, v_iss->>'note',
          v_admin_id, v_loc_id, 'open', v_admin_id, v_admin_id
        );
      END IF;
    END LOOP;

    -- 6. Check-outs
    v_idx := 0;
    FOR v_co IN SELECT * FROM jsonb_array_elements(v_p->'checkouts') LOOP
      v_idx := v_idx + 1;
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_co->>'asset') LIMIT 1;
      SELECT id INTO v_emp_id FROM app.employees WHERE company_id = v_comp_id AND employee_code = (v_co->>'emp') LIMIT 1;
      IF v_asset_id IS NOT NULL AND v_emp_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM app.checkouts WHERE company_id = v_comp_id AND checkout_code = (v_p->>'code') || '-CO-' || lpad(v_idx::text, 3, '0')
      ) THEN
        INSERT INTO app.checkouts (
          company_id, checkout_code, asset_id, employee_id, checked_out_at, checked_out_by,
          due_at, checked_in_at, checked_in_by, status, notes, checkout_channel, created_by, updated_by
        ) VALUES (
          v_comp_id, (v_p->>'code') || '-CO-' || lpad(v_idx::text, 3, '0'),
          v_asset_id, v_emp_id,
          now() - make_interval(days => (v_co->>'days_ago')::int),
          v_admin_id,
          now() + interval '14 days',
          CASE WHEN (v_co->>'status') = 'returned' THEN now() - interval '2 days' ELSE NULL END,
          CASE WHEN (v_co->>'status') = 'returned' THEN v_admin_id ELSE NULL END,
          (v_co->>'status')::app.checkout_status,
          v_co->>'note',
          'web',
          v_admin_id, v_admin_id
        );
      END IF;
    END LOOP;

    -- 7. Usage Logs + roll up usage counters on app.assets
    FOR v_u IN SELECT * FROM jsonb_array_elements(v_p->'usage') LOOP
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_u->>'asset') LIMIT 1;
      SELECT id INTO v_emp_id FROM app.employees WHERE company_id = v_comp_id AND employee_code = (v_u->>'emp') LIMIT 1;
      IF v_asset_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM app.asset_usage_logs WHERE company_id = v_comp_id AND asset_id = v_asset_id AND purpose = (v_u->>'purpose')
      ) THEN
        INSERT INTO app.asset_usage_logs (
          company_id, asset_id, employee_id, logged_by, started_at, ended_at,
          duration_minutes, meter_reading, meter_unit, purpose, condition_after
        ) VALUES (
          v_comp_id, v_asset_id, v_emp_id, v_admin_id,
          now() - interval '1 day', now() - interval '1 day' + make_interval(mins => (v_u->>'mins')::int),
          (v_u->>'mins')::int, (v_u->>'meter')::numeric, v_u->>'unit', v_u->>'purpose', 'good'
        );

        UPDATE app.assets
           SET usage_count = usage_count + 1,
               total_usage_minutes = total_usage_minutes + (v_u->>'mins')::int,
               last_used_at = now() - interval '1 day'
         WHERE id = v_asset_id;
      END IF;
    END LOOP;

    -- 8. Coverage Contracts (for the 9 orgs that didn't have them in 0069)
    FOR v_ct IN SELECT * FROM jsonb_array_elements(v_p->'contracts') LOOP
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_ct->>'asset') LIMIT 1;
      IF v_asset_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM app.asset_contracts WHERE company_id = v_comp_id AND asset_id = v_asset_id AND contract_number = (v_ct->>'num')
      ) THEN
        INSERT INTO app.asset_contracts (
          company_id, asset_id, contract_type, contract_number, vendor_name, coverage_scope,
          start_date, end_date, annual_cost, currency, sla_response_hours, sla_uptime_pct,
          status, created_by, updated_by
        ) VALUES (
          v_comp_id, v_asset_id, v_ct->>'type', v_ct->>'num', v_ct->>'vendor', v_ct->>'scope',
          current_date - (365 - (v_ct->>'days_left')::int),
          current_date + (v_ct->>'days_left')::int,
          (v_ct->>'cost')::numeric, 'USD', (v_ct->>'sla_h')::int, (v_ct->>'uptime')::numeric,
          'active', v_admin_id, v_admin_id
        );
      END IF;
    END LOOP;

    -- 9. Calibration / Inspection Certificates (for the 9 orgs that didn't have them in 0069)
    FOR v_cal IN SELECT * FROM jsonb_array_elements(v_p->'calibrations') LOOP
      SELECT id INTO v_asset_id FROM app.assets WHERE company_id = v_comp_id AND asset_code = (v_cal->>'asset') LIMIT 1;
      IF v_asset_id IS NOT NULL THEN
        UPDATE app.assets
           SET risk_tier = v_cal->>'risk',
               sanitization_status = v_cal->>'sanit',
               calibration_interval_days = (v_cal->>'interval')::int,
               last_calibrated_at = now() - make_interval(days => GREATEST(1, (v_cal->>'interval')::int - (v_cal->>'days_due')::int)),
               next_calibration_due = current_date + (v_cal->>'days_due')::int
         WHERE id = v_asset_id;

        IF NOT EXISTS (
          SELECT 1 FROM app.asset_calibrations WHERE company_id = v_comp_id AND asset_id = v_asset_id AND certificate_number = (v_cal->>'cert')
        ) THEN
          INSERT INTO app.asset_calibrations (
            company_id, asset_id, calibrated_at, next_due_date, result, certificate_number,
            calibrated_by, lab_name, standard_ref, notes, recorded_by
          ) VALUES (
            v_comp_id, v_asset_id,
            now() - make_interval(days => GREATEST(1, (v_cal->>'interval')::int - (v_cal->>'days_due')::int)),
            current_date + (v_cal->>'days_due')::int,
            'pass', v_cal->>'cert', v_cal->>'by', v_cal->>'lab',
            v_p->'terminology'->>'standardRef', v_cal->>'note', v_admin_id
          );
        END IF;
      END IF;
    END LOOP;
  END LOOP;
END $$;
