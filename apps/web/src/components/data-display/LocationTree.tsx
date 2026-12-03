import { useState } from 'react';
import { MODULES } from '../../config/modules';
import { formatNumber } from '../../services/format';

export interface LocationTreeNode {
  id: string;
  name: string;
  type: string;
  count: number;
  children?: LocationTreeNode[];
}

interface LocationTreeProps {
  nodes: LocationTreeNode[];
  selectedId: string;
  onSelect: (id: string) => void;
  defaultExpandedIds?: string[];
}

export function LocationTree({
  nodes,
  selectedId,
  onSelect,
  defaultExpandedIds = [],
}: LocationTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(defaultExpandedIds),
  );

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderNodes(list: LocationTreeNode[], depth: number) {
    return (
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {list.map((node) => {
          const hasChildren = Boolean(node.children && node.children.length > 0);
          const isExpanded = expanded.has(node.id);
          const isSelected = node.id === selectedId;

          return (
            <li key={node.id}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 10px',
                  paddingLeft: 10 + depth * 18,
                  borderRadius: 'var(--r-md)',
                  background: isSelected
                    ? MODULES.locations.tintVar
                    : 'transparent',
                }}
              >
                {hasChildren ? (
                  <button
                    type="button"
                    aria-label={
                      isExpanded ? `Collapse ${node.name}` : `Expand ${node.name}`
                    }
                    aria-expanded={isExpanded}
                    onClick={() => toggle(node.id)}
                    style={{
                      width: 18,
                      height: 18,
                      border: 0,
                      background: 'transparent',
                      padding: 0,
                      color: 'var(--c-text-muted)',
                      fontSize: 11,
                      flex: 'none',
                    }}
                  >
                    {isExpanded ? '▾' : '▸'}
                  </button>
                ) : (
                  <span style={{ width: 18, flex: 'none' }} />
                )}
                <button
                  type="button"
                  aria-current={isSelected ? 'location' : undefined}
                  onClick={() => onSelect(node.id)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    border: 0,
                    background: 'transparent',
                    padding: 0,
                    textAlign: 'left',
                    fontSize: 13,
                    fontWeight: isSelected ? 600 : 500,
                    color: isSelected
                      ? MODULES.locations.textVar
                      : 'var(--c-text)',
                  }}
                >
                  <span>{node.name}</span>
                  <span
                    className="tabular-nums"
                    style={{ fontSize: 12, color: 'var(--c-text-muted)' }}
                  >
                    {formatNumber(node.count)}
                  </span>
                </button>
              </div>
              {hasChildren && isExpanded && renderNodes(node.children!, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }

  return <nav aria-label="Locations tree">{renderNodes(nodes, 0)}</nav>;
}
