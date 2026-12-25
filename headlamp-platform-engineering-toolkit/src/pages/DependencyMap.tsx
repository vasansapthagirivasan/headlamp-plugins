import {
  Alert,
  Autocomplete,
  Box,
  Chip,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import React, { useMemo } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { GraphBox, GraphLink, LayeredGraph } from '../components/LayeredGraph';
import {
  GAP_MD,
  GAP_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { kindStyle, SEVERITY_COLOR } from '../components/palette';
import {
  EmptyState,
  KindIcon,
  Legend,
  ModuleLink,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import { plural } from '../model/findings';
import {
  brokenReferences,
  buildGraph,
  EDGE_LABEL,
  GNode,
  impactOf,
  neighbourhood,
  unreferenced,
} from '../model/graph';
import { SnapshotKey } from '../model/snapshot';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'pods',
  'services',
  'endpointSlices',
  'nodes',
  'configMaps',
  'secrets',
  'serviceAccounts',
  'pvcs',
  'pvs',
  'storageClasses',
  'csiDrivers',
  'deployments',
  'replicaSets',
  'statefulSets',
  'daemonSets',
  'jobs',
  'cronJobs',
  'hpas',
  'pdbs',
  'ingresses',
  'ingressClasses',
  'networkPolicies',
  'gateways',
  'gatewayClasses',
  'httpRoutes',
  'grpcRoutes',
  'certificates',
  'issuers',
  'clusterIssuers',
  'argoApplications',
  'fluxHelmReleases',
  'fluxKustomizations',
];

const PER_COLUMN = 10;
const PICKER_MIN = 420;
const OPTION_LIMIT = 80;
const MAX_DEPTH = 3;
const DEPTHS = Array.from({ length: MAX_DEPTH }, (_, i) => i + 1);
const ICON_CELL = 40;
const TABLE_LIMIT = 200;

const label = (n: GNode) => `${n.kind} ${n.namespace ? `${n.namespace}/` : ''}${n.name}`;

/** Where a node opens: a toolkit module when one specialises in the kind, else Headlamp. */
function NodeLink({ n }: { n: GNode }) {
  if (n.kind === 'Pod')
    return (
      <ModuleLink route={ROUTES.pods} query={{ ns: n.namespace, name: n.name }}>
        {n.name}
      </ModuleLink>
    );
  if (n.kind === 'Service')
    return (
      <ModuleLink route={ROUTES.services} query={{ ns: n.namespace, name: n.name }}>
        {n.name}
      </ModuleLink>
    );
  if (n.missing) return <span>{n.name}</span>;
  return <ObjLink kind={n.kind} namespace={n.namespace} name={n.name} />;
}

function nodeState(n: GNode) {
  if (n.missing)
    return (
      <SeverityChip
        severity={n.optional ? 'info' : 'error'}
        label={n.optional ? 'missing (optional)' : 'missing'}
      />
    );
  if (n.unverified) return <SeverityChip severity="info" label="not verified" />;
  return <SeverityChip severity="ok" label="exists" />;
}

export function DependencyMap() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const [params, setParams] = useQueryParams();
  const depth = Number(params.get('depth') ?? 1) || 1;
  const g = useMemo(() => buildGraph(s), [s]);
  const nodes = useMemo(
    () => [...g.nodes.values()].sort((a, b) => label(a).localeCompare(label(b))),
    [g]
  );
  const edgesTotal = useMemo(() => [...g.out.values()].reduce((n, e) => n + e.length, 0), [g]);
  const broken = useMemo(() => brokenReferences(g), [g]);
  const orphans = useMemo(() => unreferenced(g, s), [g, s]);
  const unverified = nodes.filter(n => n.unverified);
  const focusId = params.get('id') ?? '';
  const focus = g.nodes.get(focusId);
  const view = useMemo(
    () => (focus ? neighbourhood(g, focus.id, depth, PER_COLUMN) : null),
    [g, focus, depth]
  );
  const impact = useMemo(() => (focus ? impactOf(g, focus.id) : null), [g, focus]);

  const columns: GraphBox[][] = (view?.columns ?? []).map(col =>
    col.map(n => ({
      id: n.id,
      kind: n.kind,
      title: n.name,
      subtitle: n.namespace ? `${n.kind} · ${n.namespace}` : n.kind,
      missing: n.missing && !n.optional,
      unverified: n.unverified || (n.missing && n.optional),
    }))
  );
  const links: GraphLink[] = (view?.edges ?? []).map(e => ({
    from: e.from,
    to: e.to,
    label: EDGE_LABEL[e.type],
    dashed: e.soft,
    color: g.nodes.get(e.to)?.missing ? SEVERITY_COLOR.error : undefined,
  }));
  const focusCol = (view?.columns ?? []).findIndex(c => c.some(n => n.id === focusId));
  const titles = (view?.columns ?? []).map((_, i) => {
    if (i === focusCol) return 'Selected';
    return i < focusCol ? `Used by (${focusCol - i})` : `Depends on (${i - focusCol})`;
  });

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.dependencies} state={state} />
      <TileGrid>
        <StatTile
          icon="mdi:graph-outline"
          label="Objects"
          value={nodes.length.toLocaleString()}
          sub={`${edgesTotal.toLocaleString()} relationships`}
          accent={kindStyle('Deployment').color}
        />
        <StatTile
          icon="mdi:link-variant-off"
          label="Broken references"
          value={broken.filter(b => b.severity === 'error').length}
          sub="referenced object does not exist"
          severity={broken.some(b => b.severity === 'error') ? 'error' : 'ok'}
        />
        <StatTile
          icon="mdi:link-variant-minus"
          label="Optional, missing"
          value={broken.filter(b => b.severity === 'info').length}
          sub="optional: true references"
          severity="info"
        />
        <StatTile
          icon="mdi:shield-key-outline"
          label="Not verifiable"
          value={unverified.length}
          sub="kind could not be listed (RBAC)"
          severity={unverified.length ? 'info' : 'ok'}
        />
        <StatTile
          icon="mdi:package-variant-closed-remove"
          label="Unreferenced"
          value={orphans.length}
          sub="ConfigMaps, Secrets, PVCs nothing mounts"
          severity={orphans.length ? 'info' : 'ok'}
        />
      </TileGrid>

      <Panel
        title="Explore relationships"
        icon="mdi:magnify"
        subtitle="Pick any object: the graph shows what uses it (left) and what it depends on (right). Dashed links are policies and budgets, not hard dependencies."
      >
        <Box display="flex" gap={GAP_MD} flexWrap="wrap" alignItems="center" pt={GAP_SM}>
          <Autocomplete
            size="small"
            options={nodes}
            value={focus ?? null}
            onChange={(_, v) => setParams({ id: v?.id })}
            getOptionLabel={label}
            filterOptions={(opts, st) => {
              const q = st.inputValue.toLowerCase();
              return opts.filter(o => label(o).toLowerCase().includes(q)).slice(0, OPTION_LIMIT);
            }}
            renderOption={(props, o) => (
              <li {...props} key={o.id}>
                <Box display="flex" gap={GAP_SM} alignItems="center">
                  <KindIcon kind={o.kind} />
                  {label(o)}
                  {o.missing && <SeverityChip severity="error" label="missing" />}
                </Box>
              </li>
            )}
            sx={{ minWidth: PICKER_MIN, flex: 1 }}
            renderInput={p => <TextField {...p} label="Object (kind, namespace or name)" />}
          />
          <TextField
            select
            size="small"
            label="Depth"
            value={depth}
            onChange={e => setParams({ depth: e.target.value })}
          >
            {DEPTHS.map(d => (
              <MenuItem key={d} value={d}>
                {d} hop{d > 1 ? 's' : ''}
              </MenuItem>
            ))}
          </TextField>
        </Box>
        {!focus && (
          <Box mt={GAP_MD}>
            <Typography variant="body2" color="text.secondary">
              Start from an Ingress to see the whole request path, or from a Secret or ConfigMap to
              see who would break if it changed.
            </Typography>
            <Box display="flex" gap={GAP_SM} flexWrap="wrap" mt={GAP_SM}>
              {nodes
                .filter(n => n.kind === 'Ingress' || n.kind === 'HTTPRoute')
                .slice(0, PER_COLUMN)
                .map(n => (
                  <Chip
                    key={n.id}
                    size="small"
                    variant="outlined"
                    label={label(n)}
                    onClick={() => setParams({ id: n.id })}
                  />
                ))}
            </Box>
          </Box>
        )}
      </Panel>

      {focus && view && impact && (
        <Box display="flex" flexDirection="column" gap={SECTION_GAP} mt={SECTION_GAP}>
          <Panel title={label(focus)} icon={kindStyle(focus.kind).icon} actions={nodeState(focus)}>
            <LayeredGraph
              columns={columns}
              links={links}
              columnTitles={titles}
              selected={focus.id}
              onSelect={id => setParams({ id })}
              ariaLabel={`Relationships of ${label(focus)}`}
            />
            {view.truncated > 0 && (
              <Typography variant="caption" color="text.secondary">
                {view.truncated} more object(s) not drawn (over {PER_COLUMN} per column); they are
                listed below.
              </Typography>
            )}
            <Box mt={GAP_SM}>
              <Legend
                items={[
                  { color: SEVERITY_COLOR.ok, label: 'dependency' },
                  { color: SEVERITY_COLOR.info, label: 'policy / budget (soft)', dashed: true },
                  { color: SEVERITY_COLOR.error, label: 'missing object' },
                ]}
              />
            </Box>
          </Panel>
          <Box
            display="grid"
            gap={SECTION_GAP}
            gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr' }}
            alignItems="start"
          >
            <Panel
              title="Impact analysis"
              icon="mdi:alert-decagram-outline"
              subtitle={`If ${focus.kind} ${focus.name} were deleted or broken`}
            >
              {!impact.total ? (
                <Alert severity="success">Nothing in the snapshot depends on it.</Alert>
              ) : (
                <>
                  <Alert
                    severity={
                      impact.byKind.Ingress || impact.byKind.HTTPRoute || impact.byKind.Service
                        ? 'error'
                        : 'warning'
                    }
                    sx={{ mb: GAP_SM }}
                  >
                    {plural(impact.total, 'object')} depend on it transitively:{' '}
                    {Object.entries(impact.byKind)
                      .sort((a, b) => b[1] - a[1])
                      .map(([k, n]) => `${n} ${k}`)
                      .join(', ')}
                    .
                  </Alert>
                  <Table size="small">
                    <TableBody>
                      {impact.ids.slice(0, TABLE_LIMIT).map(id => {
                        const n = g.nodes.get(id);
                        return n ? (
                          <TableRow key={id}>
                            <TableCell sx={{ width: ICON_CELL }}>
                              <KindIcon kind={n.kind} />
                            </TableCell>
                            <TableCell>{n.kind}</TableCell>
                            <TableCell>
                              <NodeLink n={n} />
                            </TableCell>
                            <TableCell>{n.namespace ?? '—'}</TableCell>
                          </TableRow>
                        ) : null;
                      })}
                    </TableBody>
                  </Table>
                </>
              )}
            </Panel>
            <Panel title="Direct relationships" icon="mdi:link-variant">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {['Direction', 'Relationship', 'Object', 'State'].map(h => (
                      <TableCell key={h}>{h}</TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {[
                    ...(g.out.get(focus.id) ?? []).map(e => ({
                      e,
                      other: g.nodes.get(e.to),
                      dir: 'depends on',
                    })),
                    ...(g.in.get(focus.id) ?? []).map(e => ({
                      e,
                      other: g.nodes.get(e.from),
                      dir: 'used by',
                    })),
                  ].map(({ e, other, dir }, i) =>
                    other ? (
                      <TableRow key={`${e.from}-${e.to}-${e.type}-${i}`}>
                        <TableCell>{dir}</TableCell>
                        <TableCell>
                          {EDGE_LABEL[e.type]}
                          {e.detail ? ` (${e.detail})` : ''}
                          {e.soft ? ' · soft' : ''}
                        </TableCell>
                        <TableCell>
                          <Box display="flex" gap={GAP_SM} alignItems="center">
                            <KindIcon kind={other.kind} />
                            <NodeLink n={other} />
                          </Box>
                        </TableCell>
                        <TableCell>{nodeState(other)}</TableCell>
                      </TableRow>
                    ) : null
                  )}
                </TableBody>
              </Table>
            </Panel>
          </Box>
        </Box>
      )}

      <Box
        display="grid"
        gap={SECTION_GAP}
        gridTemplateColumns={{ xs: '1fr', lg: '1.4fr 1fr' }}
        alignItems="start"
        mt={SECTION_GAP}
      >
        <Panel
          title={`Broken references (${broken.length})`}
          icon="mdi:link-variant-off"
          subtitle="A spec points to an object that does not exist; optional ones are listed as info"
        >
          {!broken.length ? (
            <EmptyState icon="mdi:link-variant" title="No broken references" />
          ) : (
            <Table size="small">
              <TableHead>
                <TableRow>
                  {['', 'Referenced by', 'Relationship', 'Missing object'].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {broken.slice(0, TABLE_LIMIT).map((b, i) => {
                  const from = g.nodes.get(b.from);
                  const to = g.nodes.get(b.to);
                  return from && to ? (
                    <TableRow
                      key={`${b.from}-${b.to}-${i}`}
                      hover
                      onClick={() => setParams({ id: to.id })}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell>
                        <SeverityChip
                          severity={b.severity}
                          label={b.severity === 'error' ? 'broken' : 'optional'}
                        />
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                          {from.kind} {from.namespace}/{from.name}
                        </Typography>
                      </TableCell>
                      <TableCell>{EDGE_LABEL[b.type]}</TableCell>
                      <TableCell>
                        {to.kind} {to.name}
                      </TableCell>
                    </TableRow>
                  ) : null;
                })}
              </TableBody>
            </Table>
          )}
        </Panel>
        <Panel
          title={`Unreferenced (${orphans.length})`}
          icon="mdi:package-variant-closed-remove"
          subtitle="Nothing in a pod or workload spec references these. Applications may still read them via the API: verify before cleanup."
        >
          {!orphans.length ? (
            <Typography variant="body2" color="text.secondary">
              Every ConfigMap, Secret and PVC is referenced.
            </Typography>
          ) : (
            <Table size="small">
              <TableBody>
                {orphans.slice(0, TABLE_LIMIT).map(n => (
                  <TableRow key={n.id}>
                    <TableCell sx={{ width: ICON_CELL }}>
                      <KindIcon kind={n.kind} />
                    </TableCell>
                    <TableCell>
                      <ObjLink kind={n.kind} namespace={n.namespace} name={n.name} />
                    </TableCell>
                    <TableCell>{n.namespace}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Panel>
      </Box>
    </Box>
  );
}
