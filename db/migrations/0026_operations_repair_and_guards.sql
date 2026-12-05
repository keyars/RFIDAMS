-- ============================================================================
-- Migration 0026: Make existing Operations rows consistent, then guard them
-- Reference: docs/plans/operations_implementation_plan.md §2.1, §7
-- No history is invented here; development sample data comes from the seed scripts.
-- ============================================================================

-- D3: one code for "Under maintenance"
UPDATE app.assets SET status = 'under_repair' WHERE status = 'under_maintenance';

-- D7: overdue is worked out from the due date, never stored
UPDATE app.checkouts SET status = 'checked_out' WHERE status = 'overdue';
UPDATE app.checkouts SET status = 'returned' WHERE status = 'checked_out' AND checked_in_at IS NOT NULL;

-- D6: one open check-out per asset, whatever its status
DROP INDEX app.uq_checkouts_one_open_per_asset;
CREATE UNIQUE INDEX uq_checkouts_one_open_per_asset ON app.checkouts (company_id, asset_id) WHERE checked_in_at IS NULL AND status <> 'lost';

-- Lines of transfers that are still moving hold their asset
UPDATE app.transfer_items i SET is_open = true
  FROM app.transfers t
 WHERE t.id = i.transfer_id
   AND (t.status IN ('requested', 'approved', 'in_transit') OR (t.status = 'partially_received' AND i.result = 'missing' AND i.resolution IS NULL));

-- Locks for records that existed before the triggers
INSERT INTO app.operation_locks (company_id, asset_id, op_type, ref_id)
SELECT company_id, asset_id, 'checkout', id FROM app.checkouts WHERE checked_in_at IS NULL AND status = 'checked_out'
ON CONFLICT DO NOTHING;

INSERT INTO app.operation_locks (company_id, asset_id, op_type, ref_id)
SELECT d.company_id, x, 'disposal', d.id FROM app.disposals d, unnest(d.asset_ids) x
 WHERE d.method <> 'write_off' AND d.status IN ('pending_approval', 'approved')
ON CONFLICT DO NOTHING;

-- Numbering continues after existing codes
UPDATE app.numbering_rules n SET next_value = GREATEST(n.next_value, 1 + COALESCE((
  SELECT max(substring(c.checkout_code FROM '(\d+)$')::bigint) FROM app.checkouts c WHERE c.company_id = n.company_id), 0))
 WHERE n.id_kind = 'checkout';
UPDATE app.numbering_rules n SET next_value = GREATEST(n.next_value, 1 + COALESCE((
  SELECT max(substring(t.transfer_code FROM '(\d+)$')::bigint) FROM app.transfers t WHERE t.company_id = n.company_id), 0))
 WHERE n.id_kind = 'transfer';
