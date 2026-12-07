import type { Db } from '../data/db/types';

export type LocationRow = { id: string; parent_id: string | null; path: string | null; name: string | null; expected_asset_count: number | null; next_audit_due: string | null; last_audited_at: string | null; depth?: number; code?: string; type?: string };
export type ServerStat = { id: string; assets: number; tagged: number; downloaded: boolean; kept_by_task: boolean; last_audited_at: string | null; next_audit_due: string | null };

export type TreeNode = {
  id: string; name: string; path: string; depth: number; parentId: string | null; code: string | null; type: string | null;
  assets: number; tagged: number; coveragePct: number | null; lastAuditedAt: string | null; nextAuditDue: string | null;
  downloaded: boolean; keptByTask: boolean; children: TreeNode[]; directAssets: number;
};

export async function readLocations(db: Db): Promise<LocationRow[]> {
  const rows = await db.all<{ id: string; parent_id: string | null; path: string | null; name: string | null; expected_asset_count: number | null; next_audit_due: string | null; last_audited_at: string | null; data: string }>(
    'SELECT id, parent_id, path, name, expected_asset_count, next_audit_due, last_audited_at, data FROM locations ORDER BY path',
  );
  return rows.map((r) => {
    let d: { depth?: number; code?: string; type?: string } = {};
    try { d = JSON.parse(r.data); } catch { /* the saved copy is damaged: show what the columns hold */ }
    return { ...r, depth: d.depth, code: d.code, type: d.type };
  });
}

const pathDepth = (p: string) => (p ? p.split('.').length - 1 : 0);

/**
 * The location tree with each place's asset count (itself and everything below it).
 * Counts come from the server's branch-wide answer when there is one; without it, from the locations' expected counts.
 * `coveragePct` is the share of the subtree's assets sitting in locations that are audited and not overdue.
 */
export function buildTree(locations: LocationRow[], stats: ServerStat[] | null, today: string): TreeNode[] {
  const stat = new Map((stats ?? []).map((s) => [s.id, s]));
  const nodes = new Map<string, TreeNode>();
  for (const l of locations) {
    if (!l.id || !l.path) continue;
    const s = stat.get(l.id);
    nodes.set(l.id, {
      id: l.id, name: l.name?.trim() || l.code || 'Unnamed location', path: l.path, depth: l.depth ?? pathDepth(l.path), parentId: l.parent_id, code: l.code ?? null, type: l.type ?? null,
      assets: 0, tagged: 0, coveragePct: null, lastAuditedAt: s?.last_audited_at ?? l.last_audited_at, nextAuditDue: s?.next_audit_due ?? l.next_audit_due,
      downloaded: s?.downloaded ?? false, keptByTask: s?.kept_by_task ?? false, children: [], directAssets: 0,
    });
  }
  const direct = (id: string, l: LocationRow) => Math.max(0, l.expected_asset_count ?? 0) || 0;
  const roots: TreeNode[] = [];
  const byPath = [...nodes.values()].sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  for (const n of byPath) {
    const parent = n.parentId ? nodes.get(n.parentId) : undefined;
    if (parent && parent !== n) parent.children.push(n); else roots.push(n);
  }
  const done = (n: TreeNode, l: LocationRow | undefined): { assets: number; tagged: number; covered: number } => {
    const s = stat.get(n.id);
    const own = s ? s.assets : direct(n.id, l ?? ({} as LocationRow));
    let subtree = 0, tagged = 0, covered = 0;
    const kids = n.children.map((k) => done(k, byId.get(k.id)));
    // The server's number for a place already includes its children; the local fallback adds them up.
    subtree = s ? s.assets : own + kids.reduce((a, k) => a + k.assets, 0);
    tagged = s ? s.tagged : kids.reduce((a, k) => a + k.tagged, 0);
    const mine = s ? Math.max(0, s.assets - kids.reduce((a, k) => a + k.assets, 0)) : own;
    n.directAssets = mine;
    const ok = !!n.lastAuditedAt && !(n.nextAuditDue && n.nextAuditDue < today);
    covered = (ok ? mine : 0) + kids.reduce((a, k) => a + k.covered, 0);
    n.assets = subtree; n.tagged = tagged;
    n.coveragePct = subtree > 0 ? Math.round((covered / subtree) * 100) : null;
    return { assets: subtree, tagged, covered };
  };
  const byId = new Map(locations.map((l) => [l.id, l]));
  for (const r of roots) done(r, byId.get(r.id));
  return roots;
}

export function findNode(roots: TreeNode[], id: string): TreeNode | null {
  for (const r of roots) { if (r.id === id) return r; const f = findNode(r.children, id); if (f) return f; }
  return null;
}
export function ancestors(roots: TreeNode[], id: string): TreeNode[] {
  const walk = (list: TreeNode[], trail: TreeNode[]): TreeNode[] | null => {
    for (const n of list) { if (n.id === id) return trail; const f = walk(n.children, [...trail, n]); if (f) return f; }
    return null;
  };
  return walk(roots, []) ?? [];
}
