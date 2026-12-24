import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Chip,
  InputAdornment,
  List,
  ListItemButton,
  MenuItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { GraphBox, GraphLink, LayeredGraph } from '../components/LayeredGraph';
import {
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { EVIDENCE_COLOR, kindStyle, SEVERITY_COLOR } from '../components/palette';
import {
  EmptyState,
  FindingList,
  KeyValues,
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
import { plural, Severity } from '../model/findings';
import { allRouteEdges, RouteEdge } from '../model/routing';
import { serviceIndex, ServiceView, viewService } from '../model/services';
import { SnapshotKey } from '../model/snapshot';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'services',
  'endpointSlices',
  'pods',
  'ingresses',
  'httpRoutes',
  'grpcRoutes',
  'gateways',
];
const LIST_WIDTH = 320;
const LIST_HEIGHT = 'calc(100vh - 330px)';
const LIST_LIMIT = 300;
const GRAPH_COLUMN_LIMIT = 12;
const SELECTED_ALPHA = 0.12;
const TITLE_ICON = 24;
const HEALTH_LABEL: Record<Severity, string> = {
  ok: 'Healthy',
  info: 'Healthy',
  warning: 'Degraded',
  error: 'Broken',
};

function readinessSeverity(ready: number, total: number): Severity | undefined {
  if (total && ready === 0) return 'error';
  return ready < total ? 'warning' : undefined;
}

function graphFor(
  v: ServiceView,
  routes: RouteEdge[]
): { columns: GraphBox[][]; links: GraphLink[] } {
  const svcId = `svc:${v.namespace}/${v.name}`;
  const routeBoxes: GraphBox[] = [];
  const links: GraphLink[] = [];
  routes.forEach(r => {
    const id = `route:${r.via}/${r.viaNamespace}/${r.viaName}`;
    if (!routeBoxes.some(b => b.id === id))
      routeBoxes.push({
        id,
        kind: r.via,
        title: r.viaName,
        subtitle: `${r.host}${r.path}${r.tls ? ' · TLS' : ''}`,
        severity: r.accepted === false ? 'error' : undefined,
      });
    if (!links.some(l => l.from === id))
      links.push({
        from: id,
        to: svcId,
        label: r.port ? `:${r.port}` : undefined,
        color: EVIDENCE_COLOR.configured,
      });
  });
  const svcBox: GraphBox = {
    id: svcId,
    kind: 'Service',
    title: v.name,
    subtitle: `${v.type}${v.headless ? ' (headless)' : ''} · ${v.ready}/${
      v.ready + v.notReady
    } ready`,
    severity: v.health,
  };
  const sliceBoxes: GraphBox[] = v.slices.slice(0, GRAPH_COLUMN_LIMIT).map(s => {
    const eps = s.endpoints ?? [];
    const ready = eps.filter(e => e.conditions?.ready !== false).length;
    return {
      id: `slice:${s.metadata.name}`,
      kind: 'EndpointSlice',
      title: s.metadata.name,
      subtitle: `${s.addressType ?? ''} · ${ready}/${eps.length} ready`,
      severity: readinessSeverity(ready, eps.length),
    };
  });
  sliceBoxes.forEach(b => links.push({ from: svcId, to: b.id, color: EVIDENCE_COLOR.observed }));
  const podNames = [
    ...new Set([
      ...v.pods.map(p => p.metadata.name),
      ...v.endpoints.map(e => e.pod).filter((p): p is string => !!p),
    ]),
  ];
  const podBoxes: GraphBox[] = podNames.slice(0, GRAPH_COLUMN_LIMIT).map(name => {
    const ep = v.endpoints.find(e => e.pod === name);
    const selected = v.pods.some(p => p.metadata.name === name);
    return {
      id: `pod:${name}`,
      kind: 'Pod',
      title: name,
      subtitle: ep
        ? `${ep.address}${ep.ready ? '' : ' · not ready'}${ep.terminating ? ' · terminating' : ''}`
        : 'selected, no endpoint',
      severity: ep?.ready ? undefined : 'warning',
      unverified: !selected,
    };
  });
  if (podNames.length > GRAPH_COLUMN_LIMIT)
    podBoxes.push({
      id: 'pod:more',
      kind: 'Pod',
      title: `+${podNames.length - GRAPH_COLUMN_LIMIT} more`,
      overflow: true,
    });
  podBoxes.forEach(b => {
    const ep = v.endpoints.find(e => `pod:${e.pod}` === b.id);
    if (ep)
      links.push({
        from: `slice:${ep.slice}`,
        to: b.id,
        dashed: !ep.ready,
        color: EVIDENCE_COLOR.observed,
      });
    else if (!sliceBoxes.length && !b.overflow)
      links.push({ from: svcId, to: b.id, dashed: true, label: 'selector' });
  });
  const nodes = [...new Set(v.endpoints.map(e => e.node).filter((n): n is string => !!n))];
  const nodeBoxes: GraphBox[] = nodes.slice(0, GRAPH_COLUMN_LIMIT).map(n => ({
    id: `node:${n}`,
    kind: 'Node',
    title: n,
    subtitle: v.endpoints.find(e => e.node === n)?.zone ?? 'node',
  }));
  v.endpoints.forEach(e => {
    if (e.node && e.pod) links.push({ from: `pod:${e.pod}`, to: `node:${e.node}` });
  });
  const columns = [routeBoxes, [svcBox], sliceBoxes, podBoxes, nodeBoxes].filter(c => c.length);
  return { columns, links };
}

function ServiceDetail({ v, routes }: { v: ServiceView; routes: RouteEdge[] }) {
  const g = useMemo(() => graphFor(v, routes), [v, routes]);
  const titles = [
    routes.length ? 'Routes (configured)' : '',
    'Service',
    v.slices.length ? 'EndpointSlices (observed)' : '',
    'Pods',
    'Nodes',
  ].filter(Boolean);
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP} minWidth={0}>
      <Panel>
        <Box display="flex" alignItems="center" gap={GAP_SM} flexWrap="wrap" pt={GAP_SM}>
          <Icon
            icon={kindStyle('Service').icon}
            width={TITLE_ICON}
            color={kindStyle('Service').color}
          />
          <Typography variant="h6" sx={{ fontWeight: WEIGHT_BOLD }}>
            {v.name}
          </Typography>
          <SeverityChip severity={v.health} label={HEALTH_LABEL[v.health]} />
          <Box flex={1} />
          <ModuleLink
            route={ROUTES.dependencies}
            query={{ id: `Service/${v.namespace}/${v.name}` }}
          >
            Dependency map
          </ModuleLink>
          <ObjLink kind="Service" namespace={v.namespace} name={v.name}>
            Open in Headlamp
          </ObjLink>
        </Box>
        <Box display="flex" gap={GAP_SM} flexWrap="wrap" mt={GAP_SM}>
          <Chip size="small" label={`Namespace: ${v.namespace}`} />
          <Chip size="small" label={`Type: ${v.type}`} />
          <Chip size="small" label={`ClusterIP: ${v.svc.spec?.clusterIP ?? '—'}`} />
          <Chip size="small" label={`DNS: ${v.dnsName}`} />
          {v.externalAddresses.length > 0 && (
            <Chip size="small" label={`External: ${v.externalAddresses.join(', ')}`} />
          )}
          {v.svc.spec?.sessionAffinity === 'ClientIP' && (
            <Chip size="small" label="Session affinity: ClientIP" />
          )}
          {v.svc.spec?.externalTrafficPolicy && (
            <Chip
              size="small"
              label={`externalTrafficPolicy: ${v.svc.spec.externalTrafficPolicy}`}
            />
          )}
          {v.svc.spec?.internalTrafficPolicy === 'Local' && (
            <Chip size="small" label="internalTrafficPolicy: Local" />
          )}
        </Box>
      </Panel>
      <Panel
        title="Routing"
        icon="mdi:sitemap-outline"
        subtitle="Click a box to inspect it. Configured links are purple, observed (EndpointSlice) links green, dashed = not ready / selector only."
      >
        <LayeredGraph
          columns={g.columns}
          links={g.links}
          columnTitles={titles}
          ariaLabel={`Routing of Service ${v.name}`}
        />
        <Box mt={GAP_SM}>
          <Legend
            items={[
              { color: EVIDENCE_COLOR.configured, label: 'configured (Ingress / Route)' },
              { color: EVIDENCE_COLOR.observed, label: 'observed (EndpointSlice)' },
              { color: SEVERITY_COLOR.warning, label: 'not ready', dashed: true },
            ]}
          />
        </Box>
      </Panel>
      <Box
        display="grid"
        gap={SECTION_GAP}
        gridTemplateColumns={{ xs: '1fr', lg: 'minmax(0, 1.4fr) minmax(0, 1fr)' }}
        alignItems="start"
      >
        <Panel title="Port mapping" icon="mdi:ethernet">
          <Table size="small">
            <TableHead>
              <TableRow>
                {['Port', 'Protocol', 'NodePort', 'targetPort', 'Resolves to (per pod)'].map(h => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {!v.ports.length && (
                <TableRow>
                  <TableCell colSpan={5}>No ports.</TableCell>
                </TableRow>
              )}
              {v.ports.map(p => {
                const groups = new Map<string, string[]>();
                p.resolved.forEach(r => {
                  const k =
                    r.port === null
                      ? 'missing'
                      : `${r.container ?? '?'}:${r.port}${r.declared ? '' : ' (undeclared)'}`;
                  groups.set(k, [...(groups.get(k) ?? []), r.pod]);
                });
                return (
                  <TableRow key={`${p.port}/${p.protocol}`}>
                    <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>
                      {p.name ? `${p.name} ` : ''}
                      {p.port}
                    </TableCell>
                    <TableCell>
                      {p.protocol}
                      {p.appProtocol ? ` (${p.appProtocol})` : ''}
                    </TableCell>
                    <TableCell>{p.nodePort ?? '—'}</TableCell>
                    <TableCell>{p.targetPort}</TableCell>
                    <TableCell>
                      {!p.resolved.length && 'no selected pods'}
                      {[...groups.entries()].map(([k, pods]) => (
                        <Typography
                          key={k}
                          variant="body2"
                          color={k === 'missing' ? SEVERITY_COLOR.error : undefined}
                        >
                          {k === 'missing' ? 'named port not declared' : k} ·{' '}
                          {plural(pods.length, 'pod')}
                        </Typography>
                      ))}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Panel>
        <Panel title="Findings" icon="mdi:stethoscope">
          <FindingList
            findings={v.findings}
            empty="Selector, ports and endpoints are consistent."
          />
          <Box mt={GAP_MD}>
            <KeyValues
              rows={[
                [
                  'Selector',
                  Object.entries(v.svc.spec?.selector ?? {})
                    .map(([k, x]) => `${k}=${x}`)
                    .join(', ') || '(none)',
                ],
                ['Selected pods', v.pods.length],
                [
                  'Endpoints',
                  `${v.ready} ready · ${v.notReady} not ready · ${v.terminating} terminating`,
                ],
                ['Incoming routes', routes.length],
              ]}
            />
          </Box>
        </Panel>
      </Box>
      <Panel
        title={`Endpoints (${v.endpoints.length})`}
        icon="mdi:lan-connect"
        subtitle="Observed: maintained by the EndpointSlice controller from pod readiness"
      >
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {['Address', 'Pod', 'Node', 'Zone', 'Ready', 'Serving', 'Terminating', 'Slice'].map(
                  h => (
                    <TableCell key={h}>{h}</TableCell>
                  )
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {!v.endpoints.length && (
                <TableRow>
                  <TableCell colSpan={8}>No endpoints.</TableCell>
                </TableRow>
              )}
              {v.endpoints.map(e => (
                <TableRow key={`${e.slice}-${e.address}`}>
                  <TableCell>{e.address}</TableCell>
                  <TableCell>
                    {e.pod ? (
                      <ModuleLink route={ROUTES.pods} query={{ ns: v.namespace, name: e.pod }}>
                        {e.pod}
                      </ModuleLink>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>{e.node ?? '—'}</TableCell>
                  <TableCell>{e.zone ?? '—'}</TableCell>
                  <TableCell>
                    <SeverityChip
                      severity={e.ready ? 'ok' : 'warning'}
                      label={e.ready ? 'Yes' : 'No'}
                    />
                  </TableCell>
                  <TableCell>{e.serving ? 'Yes' : 'No'}</TableCell>
                  <TableCell>{e.terminating ? 'Yes' : 'No'}</TableCell>
                  <TableCell>{e.slice}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      </Panel>
    </Box>
  );
}

export function ServiceTopology() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const [params, setParams] = useQueryParams();
  const [q, setQ] = useState('');
  const [ns, setNs] = useState('all');
  const [onlyProblems, setOnlyProblems] = useState(false);
  const idx = useMemo(() => serviceIndex(s), [s]);
  const views = useMemo(
    () => (s.services ?? []).map(svc => viewService(svc, idx)),
    [s.services, idx]
  );
  const routes = useMemo(() => allRouteEdges(s), [s]);
  const namespaces = useMemo(() => [...new Set(views.map(v => v.namespace))].sort(), [views]);
  const filtered = views
    .filter(v => ns === 'all' || v.namespace === ns)
    .filter(v => !onlyProblems || v.health !== 'ok')
    .filter(
      v =>
        !q ||
        `${v.namespace}/${v.name} ${v.svc.spec?.clusterIP ?? ''}`
          .toLowerCase()
          .includes(q.toLowerCase())
    )
    .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
  const selected =
    views.find(v => v.namespace === params.get('ns') && v.name === params.get('name')) ??
    (params.get('name') ? undefined : filtered.find(v => v.pods.length > 1) ?? filtered[0]);
  const broken = views.filter(v => v.health === 'error');
  const degraded = views.filter(v => v.health === 'warning');
  const endpoints = views.reduce((n, v) => n + v.ready, 0);
  const notReady = views.reduce((n, v) => n + v.notReady, 0);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.services} state={state} />
      <TileGrid>
        <StatTile
          icon="mdi:lan"
          label="Services"
          value={views.length}
          sub={`${views.filter(v => v.type === 'ClusterIP').length} ClusterIP · ${
            views.filter(v => v.type === 'NodePort').length
          } NodePort · ${views.filter(v => v.type === 'LoadBalancer').length} LB · ${
            views.filter(v => v.headless).length
          } headless`}
          accent={kindStyle('Service').color}
        />
        <StatTile
          icon="mdi:lan-connect"
          label="Ready endpoints"
          value={endpoints}
          sub={`${notReady} not ready`}
          severity={notReady ? 'warning' : 'ok'}
        />
        <StatTile
          icon="mdi:lan-disconnect"
          label="Broken Services"
          value={broken.length}
          sub="no pods, no ready endpoints or a missing named port"
          severity={broken.length ? 'error' : 'ok'}
          onClick={() => setOnlyProblems(true)}
        />
        <StatTile
          icon="mdi:alert-outline"
          label="Degraded"
          value={degraded.length}
          sub="some endpoints not ready"
          severity={degraded.length ? 'warning' : 'ok'}
          onClick={() => setOnlyProblems(true)}
        />
        <StatTile
          icon="mdi:routes"
          label="Routes"
          value={routes.length}
          sub={`${(s.ingresses ?? []).length} Ingress · ${
            (s.httpRoutes ?? []).length + (s.grpcRoutes ?? []).length
          } Gateway routes`}
          accent={kindStyle('Ingress').color}
        />
      </TileGrid>
      {!views.length && !state.initialLoading ? (
        <EmptyState icon="mdi:lan-disconnect" title="No Services">
          {state.lists.services?.message ?? 'No Service can be listed.'}
        </EmptyState>
      ) : (
        <Box
          display="grid"
          gap={SECTION_GAP}
          gridTemplateColumns={{ xs: '1fr', md: `${LIST_WIDTH}px minmax(0, 1fr)` }}
          alignItems="start"
        >
          <Panel
            title={`Services (${filtered.length})`}
            icon="mdi:lan"
            pad={false}
            actions={
              onlyProblems ? (
                <Chip size="small" label="problems only" onDelete={() => setOnlyProblems(false)} />
              ) : undefined
            }
          >
            <Box px={GAP_MD} pb={GAP_SM} display="flex" flexDirection="column" gap={GAP_SM}>
              <TextField
                size="small"
                placeholder="Search name or ClusterIP"
                value={q}
                onChange={e => setQ(e.target.value)}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <Icon icon="mdi:magnify" width={ICON_SM} />
                    </InputAdornment>
                  ),
                }}
              />
              <TextField
                select
                size="small"
                label="Namespace"
                value={ns}
                onChange={e => setNs(e.target.value)}
              >
                <MenuItem value="all">All namespaces</MenuItem>
                {namespaces.map(n => (
                  <MenuItem key={n} value={n}>
                    {n}
                  </MenuItem>
                ))}
              </TextField>
            </Box>
            <List dense sx={{ maxHeight: LIST_HEIGHT, overflowY: 'auto', py: 0 }}>
              {filtered.slice(0, LIST_LIMIT).map(v => (
                <ListItemButton
                  key={`${v.namespace}/${v.name}`}
                  selected={selected === v}
                  onClick={() => setParams({ ns: v.namespace, name: v.name })}
                  sx={{
                    borderLeft: `3px solid ${SEVERITY_COLOR[v.health]}`,
                    '&.Mui-selected': {
                      bgcolor: alpha(kindStyle('Service').color, SELECTED_ALPHA),
                    },
                  }}
                >
                  <Box minWidth={0} flex={1}>
                    <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }} noWrap>
                      {v.name}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" noWrap component="div">
                      {v.namespace} · {v.type}
                      {v.headless ? ' headless' : ''} ·{' '}
                      {(v.svc.spec?.ports ?? []).map(p => p.port).join(', ') || 'no ports'}
                    </Typography>
                  </Box>
                  <Chip
                    size="small"
                    variant="outlined"
                    label={v.type === 'ExternalName' ? 'ext' : `${v.ready}/${v.ready + v.notReady}`}
                    sx={{ ml: GAP_XS }}
                  />
                </ListItemButton>
              ))}
            </List>
          </Panel>
          {selected ? (
            <ServiceDetail
              v={selected}
              routes={routes.filter(
                r => r.serviceNamespace === selected.namespace && r.service === selected.name
              )}
            />
          ) : (
            <Panel>
              <EmptyState icon="mdi:lan-pending" title="Service not found">
                {params.get('ns')}/{params.get('name')} is not in the list.
              </EmptyState>
            </Panel>
          )}
        </Box>
      )}
    </Box>
  );
}
