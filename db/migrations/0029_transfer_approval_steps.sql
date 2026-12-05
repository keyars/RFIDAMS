-- ============================================================================
-- Migration 0029: Transfers still waiting for approval need their approval step.
-- Requests made before approval chains existed had none and could never be decided.
-- ============================================================================

INSERT INTO app.approvals (company_id, entity_type, entity_id, step, approver_role_id, requested_by, created_by, updated_by)
SELECT t.company_id, 'transfer', t.id, (s.step->>'step')::int, (s.step->>'role_id')::uuid, t.requested_by, t.requested_by, t.requested_by
  FROM app.transfers t
  JOIN LATERAL (
    SELECT r.steps FROM app.approval_rules r
     WHERE r.company_id = t.company_id AND r.entity_type = 'transfer'
     ORDER BY COALESCE(r.min_value, 0) LIMIT 1
  ) rule ON true
  CROSS JOIN LATERAL jsonb_array_elements(rule.steps) AS s(step)
 WHERE t.status = 'requested'
   AND NOT EXISTS (SELECT 1 FROM app.approvals a WHERE a.entity_type = 'transfer' AND a.entity_id = t.id);
