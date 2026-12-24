import { Icon } from '@iconify/react';
import {
  Alert,
  Autocomplete,
  Box,
  Chip,
  MenuItem,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import {
  GAP_LG,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { EVIDENCE_COLOR, kindStyle, NEUTRAL, SEVERITY_COLOR } from '../components/palette';
import {
  FindingList,
  KindIcon,
  ModuleLink,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  SeverityIcon,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import { dnsOf, exposureSummary, podHostPorts, serviceNodePorts } from '../model/exposure';
import { Severity } from '../model/findings';
import { selectorText } from '../model/labels';
import {
  connectivity,
  describePolicy,
  namespacePosture,
  policyTypes,
  selectsPod,
} from '../model/netpol';
import { allRouteEdges, RouteEdge, viewGateway } from '../model/routing';
import { isTerminal, serviceIndex, viewService } from '../model/services';
import { SnapshotKey } from '../model/snapshot';
import { Pod } from '../model/types';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'pods',
  'services',
  'endpointSlices',
  'ingresses',
  'ingressClasses',
  'httpRoutes',
  'grpcRoutes',
  'gateways',
  'gatewayClasses',
  'networkPolicies',
  'namespaces',
  'nodes',
];

type TabId = 'routing' | 'policies' | 'ports' | 'dns';
const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'routing', label: 'Ingress & Gateway', icon: 'mdi:web' },
  { id: 'policies', label: 'Network Policies', icon: 'mdi:shield-lock-outline' },
  { id: 'ports', label: 'Host & Node Ports', icon: 'mdi:ethernet' },
  { id: 'dns', label: 'DNS', icon: 'mdi:dns-outline' },
];

const HEATMAP_PORTS = 12;
const CELL = 30;
const TAB_H = 40;
const PICKER_MIN = 260;
const PORT_MIN = 110;
const DIRECTION_W = 90;
const PORTS_W = 200;
const CELL_H = 22;

const HEALTH_TEXT: Record<Severity, string> = {
  ok: 'healthy',
  info: 'healthy',
  warning: 'degraded',
  error: 'no ready backend',
};

function boolChip(v: boolean | null, yes: string, no: string) {
  if (v === null) return <SeverityChip severity="info" label="unknown" />;
  return <SeverityChip severity={v ? 'ok' : 'error'} label={v ? yes : no} />;
}

function ControllerStatus({ e }: { e: RouteEdge }) {
  if (e.via === 'Ingress')
    return e.accepted ? (
      <SeverityChip severity="ok" label="address assigned" />
    ) : (
      <SeverityChip severity="info" label="no address in status" />
    );
  return (
    <Tooltip title={e.acceptedMessage ?? ''}>
      <span>
        {boolChip(e.accepted, e.acceptedMessage ? 'accepted, with issues' : 'accepted', 'rejected')}
      </span>
    </Tooltip>
  );
}

function isolationSeverity(isolated: number, pods: number): Severity {
  if (pods && isolated === pods) return 'ok';
  return isolated ? 'info' : 'warning';
}

function RoutingTab({ s }: { s: ReturnType<typeof useSnapshot>['snapshot'] }) {
  const edges = useMemo(() => allRouteEdges(s), [s]);
  const idx = useMemo(() => serviceIndex(s), [s]);
  const health = useMemo(() => {
    const m = new Map<string, Severity | 'missing'>();
    edges.forEach(e => {
      const key = `${e.serviceNamespace}/${e.service}`;
      if (m.has(key)) return;
      const svc = (s.services ?? []).find(
        x => x.metadata.namespace === e.serviceNamespace && x.metadata.name === e.service
      );
      m.set(key, svc ? viewService(svc, idx).health : 'missing');
    });
    return m;
  }, [edges, s.services, idx]);
  const gateways = (s.gateways ?? []).map(viewGateway);
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
      <Panel
        title={`Routes (${edges.length})`}
        icon="mdi:routes"
        subtitle="Configured north-south routing: Ingress rules and Gateway API routes, with the health of each backend Service"
      >
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {[
                  'Via',
                  'Host',
                  'Path',
                  'TLS',
                  'Backend Service',
                  'Port',
                  'Weight',
                  'Backend',
                  'Controller status',
                ].map(h => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {!edges.length && (
                <TableRow>
                  <TableCell colSpan={9}>No Ingress or Gateway routes.</TableCell>
                </TableRow>
              )}
              {edges.map((e, i) => {
                const h = health.get(`${e.serviceNamespace}/${e.service}`);
                return (
                  <TableRow key={`${e.via}-${e.viaName}-${e.host}-${e.path}-${e.service}-${i}`}>
                    <TableCell>
                      <ObjLink kind={e.via} namespace={e.viaNamespace} name={e.viaName} icon />
                      <Typography variant="caption" color="text.secondary" component="div">
                        {e.viaNamespace}
                        {e.parents.length ? ` · ${e.parents.join(', ')}` : ''}
                      </Typography>
                    </TableCell>
                    <TableCell>{e.host}</TableCell>
                    <TableCell>{e.path}</TableCell>
                    <TableCell>
                      {e.tls ? (
                        <Tooltip
                          title={
                            e.tlsSecret
                              ? `Secret ${e.tlsSecret}`
                              : 'Terminated by the Gateway listener'
                          }
                        >
                          <span>
                            <ModuleLink
                              route={ROUTES.certificates}
                              query={{ ns: e.viaNamespace, secret: e.tlsSecret }}
                            >
                              {e.tlsSecret ?? 'listener'}
                            </ModuleLink>
                          </span>
                        </Tooltip>
                      ) : (
                        'no'
                      )}
                    </TableCell>
                    <TableCell>
                      <ModuleLink
                        route={ROUTES.services}
                        query={{ ns: e.serviceNamespace, name: e.service }}
                      >
                        {e.service}
                      </ModuleLink>
                    </TableCell>
                    <TableCell>{e.port || '—'}</TableCell>
                    <TableCell>{e.weight ?? '—'}</TableCell>
                    <TableCell>
                      {h === 'missing' ? (
                        <SeverityChip severity="error" label="Service missing" />
                      ) : (
                        <SeverityChip severity={h ?? 'info'} label={HEALTH_TEXT[h ?? 'info']} />
                      )}
                    </TableCell>
                    <TableCell>
                      <ControllerStatus e={e} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Box>
      </Panel>
      <Panel title={`Gateways (${gateways.length})`} icon="mdi:gate">
        {!gateways.length && (
          <Typography variant="body2" color="text.secondary">
            {s.gateways === null
              ? 'Gateways could not be listed.'
              : 'No Gateway API Gateways (or the Gateway API is not installed).'}
          </Typography>
        )}
        <Box display="flex" flexDirection="column" gap={GAP_MD}>
          {gateways.map(g => (
            <Box key={`${g.namespace}/${g.name}`}>
              <Box display="flex" alignItems="center" gap={GAP_SM} flexWrap="wrap">
                <KindIcon kind="Gateway" />
                <ObjLink kind="Gateway" namespace={g.namespace} name={g.name} />
                <Typography variant="caption" color="text.secondary">
                  {g.namespace} · class {g.className} · {g.addresses.join(', ') || 'no address'}
                </Typography>
                {boolChip(g.accepted, 'accepted', 'not accepted')}
                {boolChip(g.programmed, 'programmed', 'not programmed')}
              </Box>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {[
                      'Listener',
                      'Port',
                      'Protocol',
                      'Hostname',
                      'TLS certificate',
                      'Attached routes',
                      'Programmed',
                    ].map(h => (
                      <TableCell key={h}>{h}</TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {g.listeners.map(l => (
                    <TableRow key={l.name}>
                      <TableCell>{l.name}</TableCell>
                      <TableCell>{l.port}</TableCell>
                      <TableCell>{l.protocol}</TableCell>
                      <TableCell>{l.hostname}</TableCell>
                      <TableCell>
                        {l.tlsSecrets.length
                          ? l.tlsSecrets.map(t => (
                              <ModuleLink
                                key={t}
                                route={ROUTES.certificates}
                                query={{ ns: t.split('/')[0], secret: t.split('/')[1] }}
                              >
                                {t}
                              </ModuleLink>
                            ))
                          : '—'}
                      </TableCell>
                      <TableCell>{l.attachedRoutes ?? '—'}</TableCell>
                      <TableCell>
                        <Tooltip title={l.message ?? ''}>
                          <span>{boolChip(l.programmed, 'yes', 'no')}</span>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {g.findings.length > 0 && (
                <Box mt={GAP_SM}>
                  <FindingList findings={g.findings} />
                </Box>
              )}
            </Box>
          ))}
        </Box>
      </Panel>
      <Box display="grid" gap={SECTION_GAP} gridTemplateColumns={{ xs: '1fr', md: '1fr 1fr' }}>
        <Panel title="IngressClasses" icon={kindStyle('IngressClass').icon}>
          {(s.ingressClasses ?? []).map(c => (
            <Typography key={c.metadata.name} variant="body2">
              {c.metadata.name}
              {c.metadata.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true'
                ? ' (default)'
                : ''}{' '}
              · {(c as unknown as { spec?: { controller?: string } }).spec?.controller ?? ''}
            </Typography>
          ))}
          {!(s.ingressClasses ?? []).length && (
            <Typography variant="body2" color="text.secondary">
              None
            </Typography>
          )}
        </Panel>
        <Panel title="GatewayClasses" icon={kindStyle('GatewayClass').icon}>
          {(s.gatewayClasses ?? []).map(c => (
            <Typography key={c.metadata.name} variant="body2">
              {c.metadata.name} ·{' '}
              {(c as unknown as { spec?: { controllerName?: string } }).spec?.controllerName ?? ''}
            </Typography>
          ))}
          {!(s.gatewayClasses ?? []).length && (
            <Typography variant="body2" color="text.secondary">
              None
            </Typography>
          )}
        </Panel>
      </Box>
    </Box>
  );
}

// Everything that is not a digit: turns "80a" into "80", "8 080" into "8080".
// https://regex101.com/?regex=%5CD&testString=80a
const NON_DIGIT = /\D/g;
const digitsOnly = (v: string) => v.replace(NON_DIGIT, '');

const podLabel = (p: Pod) => `${p.metadata.namespace}/${p.metadata.name}`;

function ConnectivityCheck({ s }: { s: ReturnType<typeof useSnapshot>['snapshot'] }) {
  const pods = useMemo(
    () => (s.pods ?? []).filter(p => !isTerminal(p) && p.status?.podIP),
    [s.pods]
  );
  const [from, setFrom] = useState<Pod | null>(null);
  const [to, setTo] = useState<Pod | null>(null);
  const [port, setPort] = useState('');
  const [protocol, setProtocol] = useState('TCP');
  const portNum = port ? Number(port) : null;
  const toPorts = (to?.spec.containers ?? []).flatMap(c => c.ports ?? []);
  const verdict =
    from && to
      ? connectivity({ pod: from }, { pod: to }, portNum, protocol, s.networkPolicies, s.namespaces)
      : null;
  return (
    <Panel
      title="Connectivity check"
      icon="mdi:transit-connection-variant"
      subtitle="Evaluates the NetworkPolicies statically: source egress AND destination ingress. Configured intent only; enforcement depends on the CNI."
    >
      <Box display="flex" gap={GAP_MD} flexWrap="wrap" alignItems="center" pt={GAP_SM}>
        <Autocomplete
          size="small"
          options={pods}
          value={from}
          onChange={(_, v) => setFrom(v)}
          getOptionLabel={podLabel}
          sx={{ minWidth: PICKER_MIN, flex: 1 }}
          renderInput={p => <TextField {...p} label="Source pod" />}
        />
        <Icon icon="mdi:arrow-right" width={ICON_SM} />
        <Autocomplete
          size="small"
          options={pods}
          value={to}
          onChange={(_, v) => {
            setTo(v);
            const first = (v?.spec.containers ?? []).flatMap(c => c.ports ?? [])[0];
            setPort(first ? String(first.containerPort) : '');
          }}
          getOptionLabel={podLabel}
          sx={{ minWidth: PICKER_MIN, flex: 1 }}
          renderInput={p => <TextField {...p} label="Destination pod" />}
        />
        <TextField
          size="small"
          label="Port"
          value={port}
          onChange={e => setPort(digitsOnly(e.target.value))}
          sx={{ width: PORT_MIN }}
          helperText={
            toPorts.length ? `declared: ${toPorts.map(p => p.containerPort).join(', ')}` : ' '
          }
        />
        <TextField
          select
          size="small"
          label="Protocol"
          value={protocol}
          onChange={e => setProtocol(e.target.value)}
          sx={{ width: PORT_MIN }}
          helperText=" "
        >
          {['TCP', 'UDP', 'SCTP'].map(p => (
            <MenuItem key={p} value={p}>
              {p}
            </MenuItem>
          ))}
        </TextField>
      </Box>
      {verdict && (
        <Alert
          severity={verdict.allowed ? 'success' : 'error'}
          sx={{ mt: GAP_SM }}
          icon={
            <Icon
              icon={verdict.allowed ? 'mdi:check-network-outline' : 'mdi:close-network-outline'}
            />
          }
        >
          <b>{verdict.allowed ? 'Allowed by policy' : 'Blocked by policy'}</b> —{' '}
          {verdict.explanation}
        </Alert>
      )}
    </Panel>
  );
}

function PoliciesTab({ s }: { s: ReturnType<typeof useSnapshot>['snapshot'] }) {
  const namespaces = useMemo(
    () => [...new Set((s.pods ?? []).map(p => p.metadata.namespace ?? ''))].sort(),
    [s.pods]
  );
  const posture = useMemo(
    () => namespacePosture(s.pods, s.networkPolicies, namespaces),
    [s.pods, s.networkPolicies, namespaces]
  );
  const live = (s.pods ?? []).filter(p => !isTerminal(p));
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
      <ConnectivityCheck s={s} />
      <Panel
        title="Namespace isolation"
        icon="mdi:shield-half-full"
        subtitle="A pod is isolated in a direction once any policy selects it for that direction; then only the union of allowed rules applies"
      >
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {[
                  'Namespace',
                  'Pods',
                  'Policies',
                  'Ingress isolated',
                  'Egress isolated',
                  'Default deny',
                ].map(h => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {posture.map(p => (
                <TableRow key={p.namespace}>
                  <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{p.namespace}</TableCell>
                  <TableCell>{p.pods}</TableCell>
                  <TableCell>{p.policies}</TableCell>
                  <TableCell>
                    <SeverityChip
                      severity={isolationSeverity(p.ingressIsolated, p.pods)}
                      label={`${p.ingressIsolated} / ${p.pods}`}
                    />
                  </TableCell>
                  <TableCell>
                    {p.egressIsolated} / {p.pods}
                  </TableCell>
                  <TableCell>
                    {[p.defaultDenyIngress ? 'ingress' : '', p.defaultDenyEgress ? 'egress' : '']
                      .filter(Boolean)
                      .join(' + ') || 'none'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      </Panel>
      <Panel
        title={`Policies (${(s.networkPolicies ?? []).length})`}
        icon="mdi:shield-lock-outline"
      >
        {s.networkPolicies === null && (
          <Alert severity="warning">NetworkPolicies could not be listed.</Alert>
        )}
        {!(s.networkPolicies ?? []).length && s.networkPolicies !== null && (
          <Typography variant="body2" color="text.secondary">
            No NetworkPolicies: every pod accepts traffic from anywhere in the cluster.
          </Typography>
        )}
        <Box display="flex" flexDirection="column" gap={GAP_LG}>
          {(s.networkPolicies ?? []).map(p => {
            const selected = live.filter(pod => selectsPod(p, pod));
            return (
              <Box key={`${p.metadata.namespace}/${p.metadata.name}`}>
                <Box display="flex" alignItems="center" gap={GAP_SM} flexWrap="wrap">
                  <KindIcon kind="NetworkPolicy" />
                  <ObjLink
                    kind="NetworkPolicy"
                    namespace={p.metadata.namespace}
                    name={p.metadata.name}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {p.metadata.namespace} · selects{' '}
                    {selectorText(p.spec?.podSelector ?? {}) === 'all'
                      ? 'every pod'
                      : selectorText(p.spec?.podSelector)}{' '}
                    ({selected.length} pod
                    {selected.length === 1 ? '' : 's'}) · {policyTypes(p).join(' + ')}
                  </Typography>
                </Box>
                <Table size="small">
                  <TableBody>
                    {describePolicy(p).map((r, i) => (
                      <TableRow key={i}>
                        <TableCell sx={{ width: DIRECTION_W }}>
                          <Chip size="small" variant="outlined" label={r.direction} />
                        </TableCell>
                        <TableCell>
                          {r.direction === 'ingress' ? 'from' : 'to'} {r.peers}
                        </TableCell>
                        <TableCell sx={{ width: PORTS_W }}>{r.ports}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
            );
          })}
        </Box>
      </Panel>
    </Box>
  );
}

function PortsTab({ s }: { s: ReturnType<typeof useSnapshot>['snapshot'] }) {
  const sum = useMemo(() => exposureSummary(s.pods, s.services), [s.pods, s.services]);
  const host = useMemo(() => podHostPorts(s.pods), [s.pods]);
  const np = useMemo(() => serviceNodePorts(s.services), [s.services]);
  const nodes = (s.nodes ?? []).map(n => n.metadata.name).sort();
  const counts = new Map<string, number>();
  [...host.map(h => `${h.port}/${h.protocol}`), ...np.map(n => `${n.port}/${n.protocol}`)].forEach(
    k => counts.set(k, (counts.get(k) ?? 0) + 1)
  );
  const ports = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, HEATMAP_PORTS)
    .map(([k]) => k);
  const conflictKeys = new Set(sum.conflicts.map(c => `${c.node}|${c.port}/${c.protocol}`));
  const cell = (node: string, key: string) => {
    const users = [
      ...host.filter(h => h.node === node && `${h.port}/${h.protocol}` === key),
      ...np.filter(n => `${n.port}/${n.protocol}` === key).map(n => ({ ...n, node })),
    ];
    if (!users.length) return { color: NEUTRAL, icon: 'mdi:minus', title: 'Not used' };
    if (conflictKeys.has(`${node}|${key}`))
      return {
        color: SEVERITY_COLOR.error,
        icon: 'mdi:alert',
        title: `Conflict: ${users.map(u => `${u.via} ${u.namespace}/${u.owner}`).join(', ')}`,
      };
    return {
      color: users.some(u => u.via === 'NodePort') ? EVIDENCE_COLOR.configured : SEVERITY_COLOR.ok,
      icon: 'mdi:check',
      title: users.map(u => `${u.via} ${u.namespace}/${u.owner}`).join(', '),
    };
  };
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
      <TileGrid>
        <StatTile
          icon="mdi:server-network"
          label="hostNetwork pods"
          value={sum.hostNetworkPods}
          sub="share the node network namespace"
          severity={sum.hostNetworkPods ? 'info' : 'ok'}
        />
        <StatTile
          icon="mdi:ethernet"
          label="hostPort pods"
          value={sum.hostPortPods}
          sub="bind a port on their node"
          severity={sum.hostPortPods ? 'info' : 'ok'}
        />
        <StatTile
          icon="mdi:lan"
          label="NodePort / LB"
          value={`${sum.nodePortServices} / ${sum.loadBalancers}`}
          sub="Services bound on every node"
          accent={kindStyle('Service').color}
        />
        <StatTile
          icon="mdi:alert-octagon"
          label="Port conflicts"
          value={sum.conflicts.length}
          sub="same node port bound twice"
          severity={sum.conflicts.length ? 'error' : 'ok'}
        />
      </TileGrid>
      {sum.findings.length > 0 && (
        <Panel title="Findings" icon="mdi:stethoscope">
          <FindingList findings={sum.findings} />
        </Panel>
      )}
      <Panel
        title="Port usage heatmap"
        icon="mdi:grid"
        subtitle="Ports bound on nodes by hostPort / hostNetwork pods and NodePort Services (configured)"
      >
        {!ports.length ? (
          <Typography variant="body2" color="text.secondary">
            No node-level ports are bound.
          </Typography>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small" sx={{ width: 'auto' }}>
              <TableHead>
                <TableRow>
                  <TableCell>Node</TableCell>
                  {ports.map(p => (
                    <TableCell key={p} align="center">
                      {p}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {nodes.map(n => (
                  <TableRow key={n}>
                    <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{n}</TableCell>
                    {ports.map(p => {
                      const c = cell(n, p);
                      return (
                        <TableCell key={p} align="center">
                          <Tooltip title={c.title}>
                            <Box
                              width={CELL}
                              height={CELL_H}
                              mx="auto"
                              borderRadius={1}
                              bgcolor={`${c.color}33`}
                              color={c.color}
                              display="flex"
                              alignItems="center"
                              justifyContent="center"
                            >
                              <Icon icon={c.icon} width={ICON_SM} />
                            </Box>
                          </Tooltip>
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}
        <Box display="flex" gap={GAP_LG} mt={GAP_SM} flexWrap="wrap">
          {[
            { c: SEVERITY_COLOR.ok, t: 'hostPort / hostNetwork' },
            { c: EVIDENCE_COLOR.configured, t: 'NodePort (every node)' },
            { c: SEVERITY_COLOR.error, t: 'Conflict' },
            { c: NEUTRAL, t: 'Not used' },
          ].map(x => (
            <Box key={x.t} display="flex" alignItems="center" gap={GAP_XS}>
              <Box width={ICON_SM} height={ICON_SM} borderRadius={1} bgcolor={`${x.c}55`} />
              <Typography variant="caption" color="text.secondary">
                {x.t}
              </Typography>
            </Box>
          ))}
        </Box>
      </Panel>
      <Panel title={`Bindings (${host.length + np.length})`} icon="mdi:format-list-bulleted">
        <Table size="small">
          <TableHead>
            <TableRow>
              {['Port', 'Protocol', 'Via', 'Owner', 'Node'].map(h => (
                <TableCell key={h}>{h}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {host.map((h, i) => (
              <TableRow key={`h${i}`}>
                <TableCell>{h.port}</TableCell>
                <TableCell>{h.protocol}</TableCell>
                <TableCell>{h.via}</TableCell>
                <TableCell>
                  <ModuleLink route={ROUTES.pods} query={{ ns: h.namespace, name: h.owner }}>
                    {h.namespace}/{h.owner}
                  </ModuleLink>
                </TableCell>
                <TableCell>{h.node}</TableCell>
              </TableRow>
            ))}
            {np.map((n, i) => (
              <TableRow key={`n${i}`}>
                <TableCell>{n.port}</TableCell>
                <TableCell>{n.protocol}</TableCell>
                <TableCell>NodePort</TableCell>
                <TableCell>
                  <ModuleLink route={ROUTES.services} query={{ ns: n.namespace, name: n.owner }}>
                    {n.namespace}/{n.owner}
                  </ModuleLink>
                </TableCell>
                <TableCell>every node</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
    </Box>
  );
}

function DnsTab({ s }: { s: ReturnType<typeof useSnapshot>['snapshot'] }) {
  const idx = useMemo(() => serviceIndex(s), [s]);
  const dnsSvc = (s.services ?? []).find(
    x =>
      x.metadata.namespace === 'kube-system' &&
      (x.metadata.name === 'kube-dns' || x.metadata.labels?.['k8s-app'] === 'kube-dns')
  );
  const dnsView = dnsSvc ? viewService(dnsSvc, idx) : null;
  const special = (s.pods ?? [])
    .filter(p => !isTerminal(p))
    .filter(
      p =>
        (p.spec.dnsPolicy && p.spec.dnsPolicy !== 'ClusterFirst') ||
        p.spec.dnsConfig ||
        p.spec.hostNetwork
    );
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
      <Panel title="Cluster DNS" icon="mdi:dns-outline">
        {!dnsView ? (
          <Alert severity="warning">
            No kube-dns Service found in kube-system (or Services cannot be listed).
          </Alert>
        ) : (
          <Box display="flex" alignItems="center" gap={GAP_SM} flexWrap="wrap">
            <SeverityIcon severity={dnsView.health} />
            <ModuleLink
              route={ROUTES.services}
              query={{ ns: dnsView.namespace, name: dnsView.name }}
            >
              {dnsView.namespace}/{dnsView.name}
            </ModuleLink>
            <Typography variant="body2">
              ClusterIP {dnsSvc?.spec?.clusterIP} · {dnsView.ready} ready endpoint(s) · ports{' '}
              {(dnsSvc?.spec?.ports ?? []).map(p => `${p.port}/${p.protocol ?? 'TCP'}`).join(', ')}
            </Typography>
          </Box>
        )}
      </Panel>
      <Panel
        title={`Pods with non-default DNS (${special.length})`}
        icon="mdi:cog-outline"
        subtitle="dnsPolicy other than ClusterFirst, a dnsConfig, or hostNetwork"
      >
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {['Pod', 'dnsPolicy', 'Effective', 'Search domains', 'Nameservers', 'Finding'].map(
                  h => (
                    <TableCell key={h}>{h}</TableCell>
                  )
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {!special.length && (
                <TableRow>
                  <TableCell colSpan={6}>Every pod uses ClusterFirst.</TableCell>
                </TableRow>
              )}
              {special.map(p => {
                const d = dnsOf(p);
                return (
                  <TableRow key={podLabel(p)}>
                    <TableCell>
                      <ModuleLink
                        route={ROUTES.pods}
                        query={{ ns: p.metadata.namespace, name: p.metadata.name }}
                      >
                        {podLabel(p)}
                      </ModuleLink>
                    </TableCell>
                    <TableCell>{d.policy}</TableCell>
                    <TableCell>{d.effective}</TableCell>
                    <TableCell>{d.searches.join(', ') || '—'}</TableCell>
                    <TableCell>{d.nameservers.join(', ') || '—'}</TableCell>
                    <TableCell>
                      {d.finding ? (
                        <SeverityChip severity={d.finding.severity} label={d.finding.text} />
                      ) : (
                        '—'
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Box>
      </Panel>
    </Box>
  );
}

export function NetworkExplorer() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const [params, setParams] = useQueryParams();
  const tab = (TABS.find(t => t.id === params.get('tab'))?.id ?? 'routing') as TabId;
  const edges = useMemo(() => allRouteEdges(s), [s]);
  const sum = useMemo(() => exposureSummary(s.pods, s.services), [s.pods, s.services]);
  const tlsRoutes = edges.filter(e => e.tls).length;
  const live = (s.pods ?? []).filter(p => !isTerminal(p));
  const isolated = live.filter(p => (s.networkPolicies ?? []).some(np => selectsPod(np, p))).length;
  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.network} state={state} />
      <TileGrid>
        <StatTile
          icon="mdi:web"
          label="Ingresses"
          value={(s.ingresses ?? []).length}
          sub={`${tlsRoutes} of ${edges.length} routes use TLS`}
          accent={kindStyle('Ingress').color}
        />
        <StatTile
          icon="mdi:gate"
          label="Gateways"
          value={s.gateways === null ? '—' : s.gateways.length}
          sub={`${(s.httpRoutes ?? []).length} HTTPRoutes · ${
            (s.grpcRoutes ?? []).length
          } GRPCRoutes`}
          accent={kindStyle('Gateway').color}
        />
        <StatTile
          icon="mdi:shield-lock-outline"
          label="Network policies"
          value={(s.networkPolicies ?? []).length}
          sub={`${isolated} of ${live.length} pods selected by a policy`}
          severity={live.length && !isolated ? 'warning' : 'ok'}
        />
        <StatTile
          icon="mdi:ethernet"
          label="Port conflicts"
          value={sum.conflicts.length}
          sub={`${sum.hostPortPods} hostPort · ${sum.hostNetworkPods} hostNetwork pods`}
          severity={sum.conflicts.length ? 'error' : 'ok'}
        />
      </TileGrid>
      <Tabs
        value={tab}
        onChange={(_, t: TabId) => setParams({ tab: t })}
        variant="scrollable"
        scrollButtons="auto"
        sx={{ mb: GAP_MD }}
      >
        {TABS.map(t => (
          <Tab
            key={t.id}
            value={t.id}
            label={t.label}
            icon={<Icon icon={t.icon} width={ICON_SM} />}
            iconPosition="start"
            sx={{ textTransform: 'none', minHeight: TAB_H }}
          />
        ))}
      </Tabs>
      {tab === 'routing' && <RoutingTab s={s} />}
      {tab === 'policies' && <PoliciesTab s={s} />}
      {tab === 'ports' && <PortsTab s={s} />}
      {tab === 'dns' && <DnsTab s={s} />}
    </Box>
  );
}
