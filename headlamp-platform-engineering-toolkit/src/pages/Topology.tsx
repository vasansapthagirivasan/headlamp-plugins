import { Icon } from '@iconify/react';
import {
  alpha,
  Autocomplete,
  Box,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useMemo } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import {
  FONT_XS,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  RADIUS,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { kindStyle, NEUTRAL, SEVERITY_COLOR } from '../components/palette';
import {
  FindingList,
  KindIcon,
  PageHeader,
  Panel,
  SeverityChip,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import { SEVERITY_RANK } from '../model/findings';
import { SnapshotKey } from '../model/snapshot';
import {
  clusterFindings,
  domains,
  eligibility,
  HOSTNAME_KEY,
  NodeInfo,
  nodeInfos,
  Placement,
  placements,
} from '../model/topology';
import { ROUTES } from '../resources';
import { useSettings } from '../settings';

const KEYS: SnapshotKey[] = [
  'nodes',
  'pods',
  'deployments',
  'replicaSets',
  'statefulSets',
  'jobs',
  'cronJobs',
  'daemonSets',
];
const NODE_W = 200;
const DOT = 10;
const DOTS_MAX = 12;
const DIM = 0.45;
const SOFT = 0.06;
const PICKER_MIN = 380;

const placementId = (p: Placement) => `${p.ref.kind}/${p.ref.namespace}/${p.ref.name}`;

function nodeColor(n: NodeInfo): string {
  if (!n.ready) return SEVERITY_COLOR.error;
  return n.schedulable ? SEVERITY_COLOR.ok : SEVERITY_COLOR.warning;
}

function NodeCard({ n, selected }: { n: NodeInfo; selected?: Placement }) {
  const here = selected ? selected.pods.filter(p => p.spec.nodeName === n.name).length : 0;
  const elig = selected ? eligibility(selected.spec, n) : null;
  const color = nodeColor(n);
  const tip = [
    `${n.name} · ${n.ready ? 'Ready' : 'NotReady'}${n.schedulable ? '' : ' · cordoned'} · ${
      n.pods
    } pods`,
    n.taints.length
      ? `Taints: ${n.taints
          .map(t => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`)
          .join(', ')}`
      : '',
    elig && !elig.eligible
      ? `Not eligible for ${selected?.ref.name}: ${elig.reasons.join('; ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <Tooltip title={<span style={{ whiteSpace: 'pre-line' }}>{tip}</span>}>
      <Paper
        variant="outlined"
        sx={{
          p: GAP_SM,
          width: NODE_W,
          borderRadius: RADIUS,
          borderLeft: `3px solid ${color}`,
          opacity: elig && !elig.eligible ? DIM : 1,
        }}
      >
        <Box display="flex" alignItems="center" gap={GAP_XS}>
          <KindIcon kind="Node" />
          <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }} noWrap>
            {n.name}
          </Typography>
        </Box>
        <Typography variant="caption" color="text.secondary" component="div" noWrap>
          {n.roles.join(', ') || 'worker'} · {n.pods} pods
          {n.taints.length ? ` · ${n.taints.length} taint(s)` : ''}
        </Typography>
        {selected && (
          <Box display="flex" gap={GAP_XS} flexWrap="wrap" mt={GAP_XS} minHeight={DOT}>
            {Array.from({ length: Math.min(here, DOTS_MAX) }, (_, i) => (
              <Box
                key={i}
                width={DOT}
                height={DOT}
                borderRadius="50%"
                bgcolor={kindStyle('Pod').color}
              />
            ))}
            {here > DOTS_MAX && <Typography variant="caption">+{here - DOTS_MAX}</Typography>}
            {!here && (
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
                {elig?.eligible ? 'eligible, no replica' : 'not eligible'}
              </Typography>
            )}
          </Box>
        )}
      </Paper>
    </Tooltip>
  );
}

export function Topology() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const settings = useSettings();
  const [params, setParams] = useQueryParams();
  const nodes = useMemo(
    () => nodeInfos(s, settings.zoneLabel, settings.rackLabels),
    [s, settings.zoneLabel, settings.rackLabels]
  );
  const tree = useMemo(() => domains(nodes), [nodes]);
  const places = useMemo(
    () =>
      placements(s, nodes, settings.zoneLabel).sort(
        (a, b) =>
          SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.pods.length - a.pods.length
      ),
    [s, nodes, settings.zoneLabel]
  );
  const selected = places.find(p => placementId(p) === params.get('id'));
  const racks = new Set(nodes.map(n => `${n.zone}/${n.rack}`)).size;
  const spof = places.filter(p => p.pods.length > 1 && p.nodesUsed.length === 1);
  const violations = places.filter(p => p.spreads.some(sp => sp.violated));
  const cluster = clusterFindings(nodes, settings.zoneLabel);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        route={ROUTES.topology}
        state={state}
        subtitle={`Zones (${settings.zoneLabel}), racks (${settings.rackLabels.join(
          ' / '
        )}), nodes and where replicas run`}
      />
      <TileGrid>
        <StatTile
          icon="mdi:map-marker-radius-outline"
          label="Zones"
          value={tree.length}
          sub={tree.map(z => z.zone).join(', ')}
          accent={kindStyle('Node').color}
        />
        <StatTile
          icon="mdi:server-network"
          label="Racks"
          value={racks}
          sub="zone / rack combinations"
          accent={kindStyle('Node').color}
        />
        <StatTile
          icon="mdi:server"
          label="Nodes"
          value={nodes.length}
          sub={`${nodes.filter(n => n.ready).length} ready · ${
            nodes.filter(n => !n.schedulable).length
          } cordoned · ${nodes.filter(n => n.taints.length).length} tainted`}
          severity={nodes.some(n => !n.ready) ? 'warning' : 'ok'}
        />
        <StatTile
          icon="mdi:alert-octagon-outline"
          label="Single-node workloads"
          value={spof.length}
          sub="replicas > 1 on one node"
          severity={spof.length ? 'error' : 'ok'}
        />
        <StatTile
          icon="mdi:scale-unbalanced"
          label="Spread violations"
          value={violations.length}
          sub="skew above maxSkew"
          severity={violations.length ? 'warning' : 'ok'}
        />
      </TileGrid>
      {cluster.length > 0 && (
        <Box mb={SECTION_GAP}>
          <Panel title="Cluster findings" icon="mdi:stethoscope">
            <FindingList findings={cluster} />
          </Panel>
        </Box>
      )}
      <Panel
        title="Failure domains"
        icon="mdi:layers-triple-outline"
        subtitle="Pick a workload to see where its replicas run; nodes it cannot use are dimmed (hover for the reason). Only node selector, node affinity, taints and cordon are evaluated."
        actions={
          <Autocomplete
            size="small"
            options={places}
            value={selected ?? null}
            onChange={(_, v) => setParams({ id: v ? placementId(v) : undefined })}
            getOptionLabel={p =>
              `${p.ref.kind} ${p.ref.namespace}/${p.ref.name} (${p.pods.length})`
            }
            sx={{ minWidth: PICKER_MIN }}
            renderInput={p => <TextField {...p} label="Workload" />}
          />
        }
      >
        <Box display="flex" gap={GAP_MD} flexWrap="wrap" alignItems="flex-start" pt={GAP_SM}>
          {tree.map(z => (
            <Paper
              key={z.zone}
              variant="outlined"
              sx={{
                p: GAP_MD,
                borderRadius: RADIUS,
                bgcolor: alpha(kindStyle('Node').color, SOFT),
              }}
            >
              <Box display="flex" alignItems="center" gap={GAP_XS} mb={GAP_SM}>
                <Icon icon="mdi:map-marker-radius-outline" width={ICON_SM} />
                <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }}>
                  Zone {z.zone}
                </Typography>
                {selected && (
                  <Typography variant="caption" color="text.secondary">
                    ·{' '}
                    {
                      selected.pods.filter(p =>
                        z.racks.some(r => r.nodes.some(n => n.name === p.spec.nodeName))
                      ).length
                    }{' '}
                    replica(s)
                  </Typography>
                )}
              </Box>
              <Box display="flex" gap={GAP_SM} flexWrap="wrap">
                {z.racks.map(r => (
                  <Box
                    key={r.rack}
                    border={`1px dashed ${NEUTRAL}`}
                    borderRadius={RADIUS}
                    p={GAP_SM}
                  >
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      component="div"
                      mb={GAP_XS}
                    >
                      Rack {r.rack}
                    </Typography>
                    <Box display="flex" flexDirection="column" gap={GAP_SM}>
                      {r.nodes.map(n => (
                        <NodeCard key={n.name} n={n} selected={selected} />
                      ))}
                    </Box>
                  </Box>
                ))}
              </Box>
            </Paper>
          ))}
        </Box>
      </Panel>
      {selected && (
        <Box
          display="grid"
          gap={SECTION_GAP}
          gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr' }}
          mt={SECTION_GAP}
          alignItems="start"
        >
          <Panel title={`Spread of ${selected.ref.name}`} icon="mdi:scale-balance">
            <Table size="small">
              <TableHead>
                <TableRow>
                  {['Topology key', 'Replicas per domain', 'Skew', 'Constraint'].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {selected.spreads.map(sp => (
                  <TableRow key={sp.key}>
                    <TableCell>{sp.key === HOSTNAME_KEY ? 'node (hostname)' : sp.key}</TableCell>
                    <TableCell>
                      {Object.entries(sp.counts)
                        .map(([d, n]) => `${d}: ${n}`)
                        .join(' · ') || 'label not on eligible nodes'}
                    </TableCell>
                    <TableCell>{sp.skew}</TableCell>
                    <TableCell>
                      {sp.maxSkew !== undefined ? (
                        <SeverityChip
                          severity={sp.violated ? 'warning' : 'ok'}
                          label={`maxSkew ${sp.maxSkew} · ${sp.whenUnsatisfiable}`}
                        />
                      ) : (
                        'none'
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
              Skew is computed over the domains of the {selected.eligibleNodes} eligible node(s), as
              the scheduler does.
            </Typography>
          </Panel>
          <Panel title="Placement findings" icon="mdi:stethoscope">
            <FindingList
              findings={selected.findings}
              empty="Replicas are spread across failure domains."
            />
            <Typography variant="body2" mt={GAP_SM}>
              Tolerations:{' '}
              {(selected.spec?.tolerations ?? [])
                .map(
                  t =>
                    `${t.key ?? '*'}${t.operator === 'Exists' ? ' exists' : `=${t.value ?? ''}`}${
                      t.effect ? `:${t.effect}` : ''
                    }`
                )
                .join(', ') || 'none'}
            </Typography>
          </Panel>
        </Box>
      )}
      <Box mt={SECTION_GAP}>
        <Panel
          title={`Replica distribution (${places.length})`}
          icon="mdi:chart-scatter-plot"
          pad={false}
          subtitle="Deployments, StatefulSets and ReplicaSets with running pods (DaemonSets run everywhere by design)"
        >
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {[
                    'Workload',
                    'Namespace',
                    'Replicas',
                    'Nodes',
                    'Zones',
                    'Max / node',
                    'Eligible nodes',
                    'Finding',
                  ].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {places.map(p => (
                  <TableRow
                    key={placementId(p)}
                    hover
                    selected={selected === p}
                    onClick={() => setParams({ id: placementId(p) })}
                    sx={{ cursor: 'pointer' }}
                  >
                    <TableCell>
                      <Box display="flex" gap={GAP_SM} alignItems="center">
                        <KindIcon kind={p.ref.kind} />
                        <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                          {p.ref.name}
                        </Typography>
                      </Box>
                    </TableCell>
                    <TableCell>{p.ref.namespace}</TableCell>
                    <TableCell>{p.pods.length}</TableCell>
                    <TableCell>{p.nodesUsed.length}</TableCell>
                    <TableCell>{p.zonesUsed.join(', ')}</TableCell>
                    <TableCell>{p.maxPerNode}</TableCell>
                    <TableCell>{p.eligibleNodes}</TableCell>
                    <TableCell>
                      {p.findings[0] ? (
                        <SeverityChip
                          severity={p.findings[0].severity}
                          label={p.findings[0].text}
                        />
                      ) : (
                        <SeverityChip severity="ok" label="spread" />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        </Panel>
      </Box>
    </Box>
  );
}
