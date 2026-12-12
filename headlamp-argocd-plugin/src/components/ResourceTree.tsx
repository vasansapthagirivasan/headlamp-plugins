/**
 * Argo CD style resource tree: Application → tracked resources → ReplicaSets / Jobs → Pods, laid
 * out left to right. Nodes are HTML cards on top of an SVG layer with the edges. Clicking a node
 * opens a side panel with its status and a link to Headlamp's page for the object (logs, exec,
 * events, YAML, …).
 */
import { Icon } from '@iconify/react';
import {
  Alert,
  Box,
  Button,
  Divider,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Switch,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { filterTree, isProblem, layoutTree, Tree, TreeNode } from '../model/tree';
import { HEALTH, HealthBadge, kindIcon, kindShort, resourceURL, SyncBadge } from './common';

const SIZE = { w: 240, h: 56, colGap: 70, rowGap: 14 };

function NodeCard({
  node,
  selected,
  dimmed,
  onSelect,
}: {
  node: TreeNode;
  selected: boolean;
  dimmed: boolean;
  onSelect: () => void;
}) {
  const theme = useTheme();
  const bad = isProblem(node);
  const border = selected
    ? theme.palette.primary.main
    : bad && node.health && node.health !== 'Healthy'
    ? HEALTH[node.health]?.color || theme.palette.divider
    : theme.palette.divider;
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={`${node.kind} ${node.name}`}
      onClick={onSelect}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      sx={{
        width: SIZE.w,
        height: SIZE.h,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        px: 1,
        borderRadius: 1.5,
        border: 2,
        borderColor: border,
        bgcolor: 'background.paper',
        boxShadow: selected ? 4 : 1,
        cursor: 'pointer',
        opacity: dimmed ? 0.35 : 1,
        transition: 'box-shadow .15s, opacity .15s',
        '&:hover': { boxShadow: 4 },
        '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}` },
      }}
    >
      <Box
        sx={{
          width: 40,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          color: node.kind === 'Application' ? '#ef7b4d' : 'text.secondary',
        }}
      >
        <Icon icon={kindIcon(node.kind)} width={22} />
        <Typography sx={{ fontSize: '0.62rem', lineHeight: 1.2 }} color="text.secondary">
          {kindShort(node.kind)}
        </Typography>
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" noWrap title={node.name} sx={{ fontWeight: 500 }}>
          {node.name}
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
          {node.health && (
            <HealthBadge status={node.health} message={node.healthMessage} iconOnly />
          )}
          {node.sync && <SyncBadge status={node.sync} iconOnly />}
          {node.requiresPruning && (
            <Tooltip title="Requires pruning: no longer in Git">
              <Box component="span" sx={{ color: '#e96d76', display: 'inline-flex' }}>
                <Icon icon="mdi:delete-outline" width={16} />
              </Box>
            </Tooltip>
          )}
          <Typography variant="caption" color="text.secondary" noWrap>
            {node.kind === 'Pod' && node.healthMessage
              ? [node.healthMessage, ...node.info].join(' · ')
              : node.info.join(' · ')}
          </Typography>
        </Box>
      </Box>
    </Box>
  );
}

function NodePanel({ node, onClose }: { node: TreeNode; onClose: () => void }) {
  const url = resourceURL(node.kind, node.name, node.namespace);
  const pod = node.pod;
  return (
    <Box
      sx={{
        width: { xs: '100%', md: 340 },
        flexShrink: 0,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1.5,
        p: 2,
        alignSelf: 'flex-start',
        bgcolor: 'background.paper',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <Icon icon={kindIcon(node.kind)} width={22} />
        <Typography variant="subtitle1" sx={{ flex: 1, wordBreak: 'break-all' }}>
          {node.name}
        </Typography>
        <IconButton size="small" aria-label="Close" onClick={onClose}>
          <Icon icon="mdi:close" />
        </IconButton>
      </Box>
      <Typography variant="body2" color="text.secondary">
        {[node.group, node.kind].filter(Boolean).join('/')}
        {node.namespace ? ` · ${node.namespace}` : ''}
      </Typography>
      <Divider sx={{ my: 1.5 }} />
      <Box sx={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 2, rowGap: 1 }}>
        {node.health && (
          <>
            <Typography variant="body2" color="text.secondary">
              Health
            </Typography>
            <HealthBadge status={node.health} />
          </>
        )}
        {node.sync && (
          <>
            <Typography variant="body2" color="text.secondary">
              Sync
            </Typography>
            <SyncBadge status={node.sync} />
          </>
        )}
        {node.healthMessage && node.kind !== 'Pod' && (
          <>
            <Typography variant="body2" color="text.secondary">
              Message
            </Typography>
            <Typography variant="body2">{node.healthMessage}</Typography>
          </>
        )}
        {node.info.length > 0 && (
          <>
            <Typography variant="body2" color="text.secondary">
              Status
            </Typography>
            <Typography variant="body2">
              {[node.kind === 'Pod' ? node.healthMessage : null, ...node.info]
                .filter(Boolean)
                .join(' · ')}
            </Typography>
          </>
        )}
        {pod?.spec?.nodeName && (
          <>
            <Typography variant="body2" color="text.secondary">
              Node
            </Typography>
            <Typography variant="body2">{pod.spec.nodeName}</Typography>
          </>
        )}
        {pod?.status?.podIP && (
          <>
            <Typography variant="body2" color="text.secondary">
              Pod IP
            </Typography>
            <Typography variant="body2">{pod.status.podIP}</Typography>
          </>
        )}
        {(pod?.spec?.containers || []).map(c => (
          <React.Fragment key={c.name}>
            <Typography variant="body2" color="text.secondary">
              {c.name}
            </Typography>
            <Typography variant="body2" sx={{ wordBreak: 'break-all', fontFamily: 'monospace' }}>
              {c.image}
            </Typography>
          </React.Fragment>
        ))}
      </Box>
      {node.requiresPruning && (
        <Alert severity="warning" sx={{ mt: 1.5 }}>
          No longer in Git. A sync with prune deletes it.
        </Alert>
      )}
      {url && (
        <Button
          component={RouterLink}
          to={url}
          fullWidth
          variant="contained"
          sx={{ mt: 2 }}
          startIcon={<Icon icon={node.kind === 'Pod' ? 'mdi:console' : 'mdi:open-in-new'} />}
        >
          {node.kind === 'Pod' ? 'Open pod (logs, shell, events)' : `Open ${node.kind}`}
        </Button>
      )}
    </Box>
  );
}

export function ResourceTree({ tree, partial }: { tree: Tree; partial?: string }) {
  const theme = useTheme();
  const [problemsOnly, setProblemsOnly] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [zoom, setZoom] = React.useState(1);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const visible = React.useMemo(
    () => (problemsOnly ? filterTree(tree, isProblem) : null),
    [tree, problemsOnly]
  );
  const layout = React.useMemo(() => layoutTree(tree, visible, SIZE), [tree, visible]);
  const q = search.trim().toLowerCase();
  const matches = (n: TreeNode) =>
    !q || n.name.toLowerCase().includes(q) || n.kind.toLowerCase().includes(q);
  const selected = selectedId ? tree.nodes.get(selectedId) : undefined;
  const problemCount = [...tree.nodes.values()].filter(isProblem).length;

  const edgeColor = theme.palette.mode === 'dark' ? '#5a6270' : '#b8c0cc';

  return (
    <Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 2, mb: 2 }}>
        <TextField
          size="small"
          placeholder="Filter by name or kind"
          value={search}
          onChange={e => setSearch(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon icon="mdi:magnify" />
              </InputAdornment>
            ),
          }}
          sx={{ minWidth: 240 }}
        />
        <FormControlLabel
          control={
            <Switch checked={problemsOnly} onChange={e => setProblemsOnly(e.target.checked)} />
          }
          label={`Problems only (${problemCount})`}
        />
        <Box sx={{ flex: 1 }} />
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <IconButton aria-label="Zoom out" onClick={() => setZoom(z => Math.max(0.4, z - 0.1))}>
            <Icon icon="mdi:minus" />
          </IconButton>
          <Typography variant="body2" sx={{ width: 44, textAlign: 'center' }}>
            {Math.round(zoom * 100)}%
          </Typography>
          <IconButton aria-label="Zoom in" onClick={() => setZoom(z => Math.min(1.5, z + 0.1))}>
            <Icon icon="mdi:plus" />
          </IconButton>
          <Button size="small" onClick={() => setZoom(1)}>
            Reset
          </Button>
        </Box>
      </Box>
      {partial && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {partial}
        </Alert>
      )}
      <Box sx={{ display: 'flex', gap: 2, flexDirection: { xs: 'column', md: 'row' } }}>
        <Box
          sx={{
            flex: 1,
            minWidth: 0,
            overflow: 'auto',
            border: 1,
            borderColor: 'divider',
            borderRadius: 1.5,
            p: 2,
            maxHeight: '70vh',
            bgcolor: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.015)',
          }}
        >
          <Box
            sx={{
              position: 'relative',
              width: layout.width * zoom,
              height: layout.height * zoom,
            }}
          >
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                width: layout.width,
                height: layout.height,
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
              }}
            >
              <svg
                width={layout.width}
                height={layout.height}
                style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
                aria-hidden
              >
                {layout.edges.map(({ from, to }) => {
                  const x1 = from.x + SIZE.w;
                  const y1 = from.y + SIZE.h / 2;
                  const x2 = to.x;
                  const y2 = to.y + SIZE.h / 2;
                  const mx = (x1 + x2) / 2;
                  return (
                    <path
                      key={`${from.node.id}->${to.node.id}`}
                      d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
                      fill="none"
                      stroke={edgeColor}
                      strokeWidth={1.5}
                    />
                  );
                })}
              </svg>
              {layout.placed.map(p => (
                <Box key={p.node.id} sx={{ position: 'absolute', left: p.x, top: p.y }}>
                  <NodeCard
                    node={p.node}
                    selected={p.node.id === selectedId}
                    dimmed={!matches(p.node)}
                    onSelect={() => setSelectedId(p.node.id === selectedId ? null : p.node.id)}
                  />
                </Box>
              ))}
            </Box>
          </Box>
        </Box>
        {selected && <NodePanel node={selected} onClose={() => setSelectedId(null)} />}
      </Box>
    </Box>
  );
}
