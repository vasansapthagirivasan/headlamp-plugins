/**
 * The supporting objects of the resource tree (networking, storage, config, access, policy) as
 * compact sections in one rail right of the workload flow. A section shows how many objects the
 * category holds, of which kinds, and whether any needs attention; opened, it lists one row per
 * object, each opening the object's panel.
 */
import { Icon } from '@iconify/react';
import { alpha, Box, Tooltip, Typography, useTheme } from '@mui/material';
import React from 'react';
import { RAIL, RailSection } from '../model/lanes';
import { isProblem, TreeNode } from '../model/tree';
import { age } from '../model/units';
import { CATEGORY_LABEL, shortName, summarizeKinds, worstHealth } from '../model/view';
import { HEALTH, HealthBadge, kindIcon, kindShort, SyncBadge } from './common';
import { COLOR } from './TrafficView';

export const CATEGORY_ICON: Record<string, string> = {
  workloads: 'mdi:rocket-launch-outline',
  networking: 'mdi:lan',
  storage: 'mdi:database-outline',
  config: 'mdi:file-cog-outline',
  access: 'mdi:shield-account-outline',
  policy: 'mdi:shield-check-outline',
  other: 'mdi:shape-outline',
};

const categoryColor = (c: string) => COLOR[c as keyof typeof COLOR] || COLOR.other;
const kindColor = (n: TreeNode, category: string) =>
  n.kind === 'Secret' ? COLOR.secret : categoryColor(category);

const NAME_CHARS = 32;

function activate(e: React.KeyboardEvent, run: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    run();
  }
}

/** All in order, or how many objects need attention, coloured by the worst of them. */
function SectionStatus({ nodes }: { nodes: TreeNode[] }) {
  const bad = nodes.filter(isProblem);
  if (!bad.length) {
    return (
      <Tooltip title="All healthy and in sync">
        <Box sx={{ display: 'inline-flex', color: HEALTH.Healthy.color }}>
          <Icon icon="mdi:check-circle" width={18} />
        </Box>
      </Tooltip>
    );
  }
  const worst = worstHealth(bad);
  const color =
    worst && worst !== 'Healthy' ? HEALTH[worst].color : '#f4c030'; /* out of sync or prune */
  const list = bad.map(
    n =>
      `${n.kind} ${n.name}: ${[
        n.health !== 'Healthy' ? n.health : '',
        n.sync === 'OutOfSync' ? 'OutOfSync' : '',
        n.requiresPruning ? 'requires pruning' : '',
      ]
        .filter(Boolean)
        .join(', ')}`
  );
  return (
    <Tooltip
      title={
        <Box sx={{ whiteSpace: 'pre-line' }}>
          {list.slice(0, 8).join('\n')}
          {list.length > 8 ? `\n+${list.length - 8} more` : ''}
        </Box>
      }
    >
      <Box
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.25,
          px: 0.75,
          height: 22,
          borderRadius: 11,
          color,
          bgcolor: alpha(color, 0.14),
          fontSize: '0.75rem',
          fontWeight: 600,
        }}
        aria-label={`${bad.length} need attention`}
      >
        <Icon icon={worst && worst !== 'Healthy' ? HEALTH[worst].icon : 'mdi:alert'} width={14} />
        {bad.length}
      </Box>
    </Tooltip>
  );
}

function Row({
  node,
  level,
  category,
  prefixes,
  selected,
  related,
  dimmed,
  onSelect,
}: {
  node: TreeNode;
  level: number;
  category: string;
  prefixes: string[];
  selected: boolean;
  related: boolean;
  dimmed: boolean;
  onSelect: () => void;
}) {
  const theme = useTheme();
  const created = node.live?.metadata.creationTimestamp;
  const facts = [kindShort(node.kind), ...node.info].join(' · ');
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={`${node.kind} ${node.name}`}
      aria-pressed={selected}
      data-nid={node.id}
      onClick={onSelect}
      onKeyDown={e => activate(e, onSelect)}
      sx={{
        height: RAIL.row,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        pl: `${10 + level * RAIL.indent}px`,
        pr: 1,
        cursor: 'pointer',
        borderTop: 1,
        borderColor: 'divider',
        opacity: dimmed ? 0.35 : 1,
        bgcolor: selected
          ? alpha(theme.palette.primary.main, 0.16)
          : related
          ? alpha(theme.palette.info.main, 0.12)
          : 'transparent',
        boxShadow: selected
          ? `inset 3px 0 0 ${theme.palette.primary.main}`
          : related
          ? `inset 3px 0 0 ${theme.palette.info.main}`
          : 'none',
        transition: 'background-color .12s',
        '&:hover': {
          bgcolor: selected ? alpha(theme.palette.primary.main, 0.22) : 'action.hover',
        },
        '&:focus-visible': {
          outline: `2px solid ${theme.palette.primary.main}`,
          outlineOffset: -2,
        },
      }}
    >
      {level > 0 && (
        <Box sx={{ color: 'text.disabled', display: 'flex', ml: -0.5 }}>
          <Icon icon="mdi:subdirectory-arrow-right" width={14} />
        </Box>
      )}
      <Box sx={{ color: kindColor(node, category), display: 'flex', flexShrink: 0 }}>
        <Icon icon={kindIcon(node.kind)} width={17} />
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography
          noWrap
          title={node.name}
          sx={{ fontSize: '0.8rem', fontWeight: 500, lineHeight: 1.35 }}
        >
          {shortName(node.name, prefixes, NAME_CHARS - level * 2)}
        </Typography>
        <Typography
          noWrap
          title={facts}
          sx={{ fontSize: '0.7rem', lineHeight: 1.3, color: 'text.secondary' }}
        >
          {facts}
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
        {node.health && <HealthBadge status={node.health} message={node.healthMessage} iconOnly />}
        {node.sync && <SyncBadge status={node.sync} iconOnly />}
        {node.requiresPruning && (
          <Tooltip title="Requires pruning: no longer in Git">
            <Box component="span" sx={{ color: HEALTH.Degraded.color, display: 'inline-flex' }}>
              <Icon icon="mdi:delete-outline" width={16} />
            </Box>
          </Tooltip>
        )}
        {created && (
          <Typography
            title={new Date(created).toLocaleString()}
            sx={{ fontSize: '0.7rem', color: 'text.secondary', minWidth: 22, textAlign: 'right' }}
          >
            {age(created)}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

export function RailSectionView({
  section,
  x,
  prefixes,
  selectedId,
  related,
  matches,
  onToggle,
  onSelect,
}: {
  section: RailSection;
  x: number;
  /** Names to drop from the start of object names (the application's). */
  prefixes: string[];
  selectedId: string | null;
  related: Set<string>;
  /** False for objects the search does not match, to dim them. */
  matches: (n: TreeNode) => boolean;
  onToggle: () => void;
  onSelect: (n: TreeNode) => void;
}) {
  const theme = useTheme();
  const { category, group, members, rows } = section;
  const color = categoryColor(category);
  const open = !group;
  // A category with one object is never folded, so it has nothing to toggle.
  const foldable = members.length > 1;
  const statusNodes = open ? rows.map(r => r.node) : members;
  const groupRelated = !!group && related.has(group.id);
  const label = CATEGORY_LABEL[category];
  return (
    <Box
      sx={{
        position: 'absolute',
        left: x,
        top: section.y,
        width: RAIL.w,
        height: section.height,
        borderRadius: '8px',
        border: 1,
        borderColor: groupRelated ? 'info.main' : 'divider',
        bgcolor: 'background.paper',
        overflow: 'hidden',
        boxShadow: groupRelated
          ? `inset 3px 0 0 ${color}, 0 0 0 1px ${theme.palette.info.main}`
          : `inset 3px 0 0 ${color}`,
        opacity: group && !matches(group) ? 0.35 : 1,
      }}
    >
      <Box
        role={foldable ? 'button' : undefined}
        tabIndex={foldable ? 0 : undefined}
        aria-expanded={foldable ? open : undefined}
        aria-label={`${label}: ${members.length} objects, ${summarizeKinds(members)}`}
        onClick={foldable ? onToggle : undefined}
        onKeyDown={foldable ? e => activate(e, onToggle) : undefined}
        sx={{
          height: RAIL.head,
          display: 'flex',
          alignItems: 'center',
          gap: 1.25,
          pl: 1.5,
          pr: 1,
          cursor: foldable ? 'pointer' : 'default',
          '&:hover': foldable ? { bgcolor: 'action.hover' } : undefined,
          '&:focus-visible': {
            outline: `2px solid ${theme.palette.primary.main}`,
            outlineOffset: -2,
          },
        }}
      >
        <Box
          sx={{
            width: 32,
            height: 32,
            flexShrink: 0,
            borderRadius: '8px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color,
            bgcolor: alpha(color, theme.palette.mode === 'dark' ? 0.2 : 0.12),
          }}
        >
          <Icon icon={CATEGORY_ICON[category] || CATEGORY_ICON.other} width={18} />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontSize: '0.85rem', fontWeight: 600, lineHeight: 1.3 }} noWrap>
            {label}
          </Typography>
          <Typography
            noWrap
            title={summarizeKinds(members)}
            sx={{ fontSize: '0.72rem', lineHeight: 1.3, color: 'text.secondary' }}
          >
            {summarizeKinds(members)}
          </Typography>
        </Box>
        <SectionStatus nodes={statusNodes} />
        <Typography
          component="span"
          sx={{
            fontSize: '1.3rem',
            fontWeight: 700,
            lineHeight: 1,
            minWidth: 20,
            textAlign: 'right',
          }}
        >
          {members.length}
        </Typography>
        <Box sx={{ width: 20, display: 'flex', color: 'text.secondary' }}>
          {foldable && <Icon icon={open ? 'mdi:chevron-up' : 'mdi:chevron-down'} width={20} />}
        </Box>
      </Box>
      {rows.map(r => (
        <Row
          key={r.node.id}
          node={r.node}
          level={r.level}
          category={category}
          prefixes={prefixes}
          selected={r.node.id === selectedId}
          related={related.has(r.node.id)}
          dimmed={!matches(r.node)}
          onSelect={() => onSelect(r.node)}
        />
      ))}
    </Box>
  );
}
