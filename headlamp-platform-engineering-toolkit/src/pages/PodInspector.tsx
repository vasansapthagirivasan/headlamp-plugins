import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Chip,
  InputAdornment,
  List,
  ListItemButton,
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
import { ObjectEvents } from '../components/EventsTimeline';
import {
  FONT_XS,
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
import { kindStyle, SEVERITY_COLOR } from '../components/palette';
import { PodArchitecture } from '../components/PodArchitecture';
import {
  EmptyState,
  FindingList,
  KeyValues,
  Mono,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  SeverityIcon,
  useQueryParams,
} from '../components/ui';
import { formatAge } from '../model/age';
import { isolationOf } from '../model/netpol';
import { ownerChain, ownerIndex } from '../model/owners';
import { PodView, ROLE_LABEL, viewPod, VOLUME_LABEL } from '../model/podArch';
import { incomingPaths, outgoingTargets } from '../model/podTraffic';
import { allRouteEdges } from '../model/routing';
import { serviceIndex } from '../model/services';
import { SnapshotKey } from '../model/snapshot';
import { Pod } from '../model/types';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'pods',
  'services',
  'endpointSlices',
  'ingresses',
  'httpRoutes',
  'grpcRoutes',
  'gateways',
  'networkPolicies',
  'podMetrics',
  'namespaces',
  'replicaSets',
  'jobs',
];

const LIST_LIMIT = 200;
const LIST_WIDTH = 330;
const LIST_HEIGHT = 'calc(100vh - 260px)';
const SIDE_WIDTH = 330;
const SELECTED_ALPHA = 0.12;
const LIST_PORTS = 2;
const DIGEST_CHARS = 19;
const TAB_H = 40;
const TITLE_ICON = 26;

type TabId = 'architecture' | 'containers' | 'ports' | 'volumes' | 'security' | 'events';
const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'architecture', label: 'Architecture', icon: 'mdi:sitemap-outline' },
  { id: 'containers', label: 'Containers', icon: 'mdi:docker' },
  { id: 'ports', label: 'Ports & Exposure', icon: 'mdi:ethernet' },
  { id: 'volumes', label: 'Volumes', icon: 'mdi:database-outline' },
  { id: 'security', label: 'Security', icon: 'mdi:shield-outline' },
  { id: 'events', label: 'Events', icon: 'mdi:timeline-clock-outline' },
];

const STATUS_FILTERS = ['all', 'problems', 'running', 'pending', 'completed'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const quickHealth = (p: Pod): 'ok' | 'warning' | 'error' => {
  const st = [...(p.status?.containerStatuses ?? []), ...(p.status?.initContainerStatuses ?? [])];
  if (p.status?.phase === 'Failed' || st.some(s => s.state?.waiting?.reason?.includes('BackOff')))
    return 'error';
  if (p.status?.phase === 'Pending') return 'warning';
  const ready = p.status?.conditions?.some(c => c.type === 'Ready' && c.status === 'True');
  return ready || p.status?.phase === 'Succeeded' ? 'ok' : 'warning';
};

const FILTER: Record<StatusFilter, (p: Pod) => boolean> = {
  all: () => true,
  problems: p => quickHealth(p) !== 'ok',
  running: p => p.status?.phase === 'Running',
  pending: p => p.status?.phase === 'Pending',
  completed: p => p.status?.phase === 'Succeeded' || p.status?.phase === 'Failed',
};

/** Matches name, namespace, IP, node, image and declared ports. */
function matches(p: Pod, q: string): boolean {
  if (!q) return true;
  const hay = [
    p.metadata.name,
    p.metadata.namespace,
    p.status?.podIP,
    p.spec.nodeName,
    ...p.spec.containers.map(c => c.image),
    ...p.spec.containers.flatMap(c => (c.ports ?? []).map(x => String(x.containerPort))),
  ]
    .join(' ')
    .toLowerCase();
  return (
    q
      .toLowerCase()
      // Whitespace runs between search terms: splits "web 8080" into "web", "8080".
      // https://regex101.com/?regex=%5Cs%2B&testString=web%20%208080
      .split(/\s+/)
      .every(term => hay.includes(term))
  );
}

function PodList(props: { pods: Pod[]; selected: string | null; onSelect: (p: Pod) => void }) {
  const [q, setQ] = useState('');
  const [ns, setNs] = useState('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const namespaces = useMemo(
    () => [...new Set(props.pods.map(p => p.metadata.namespace ?? ''))].sort(),
    [props.pods]
  );
  const filtered = useMemo(
    () =>
      props.pods
        .filter(p => ns === 'all' || p.metadata.namespace === ns)
        .filter(FILTER[status])
        .filter(p => matches(p, q.trim()))
        .sort(
          (a, b) =>
            (a.metadata.namespace ?? '').localeCompare(b.metadata.namespace ?? '') ||
            a.metadata.name.localeCompare(b.metadata.name)
        ),
    [props.pods, q, ns, status]
  );
  return (
    <Panel title={`Pods (${filtered.length.toLocaleString()})`} icon="mdi:cube-outline" pad={false}>
      <Box px={GAP_MD} pb={GAP_SM} display="flex" flexDirection="column" gap={GAP_SM}>
        <TextField
          size="small"
          placeholder="Search name, IP, node, image, port"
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
        <Box display="flex" gap={GAP_SM}>
          <TextField
            select
            size="small"
            label="Namespace"
            value={ns}
            onChange={e => setNs(e.target.value)}
            sx={{ flex: 1 }}
          >
            <MenuItem value="all">All namespaces</MenuItem>
            {namespaces.map(n => (
              <MenuItem key={n} value={n}>
                {n}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Status"
            value={status}
            onChange={e => setStatus(e.target.value as StatusFilter)}
            sx={{ flex: 1 }}
          >
            {STATUS_FILTERS.map(s => (
              <MenuItem key={s} value={s}>
                {s[0].toUpperCase() + s.slice(1)}
              </MenuItem>
            ))}
          </TextField>
        </Box>
      </Box>
      <List dense sx={{ maxHeight: LIST_HEIGHT, overflowY: 'auto', py: 0 }}>
        {filtered.slice(0, LIST_LIMIT).map(p => {
          const id = `${p.metadata.namespace}/${p.metadata.name}`;
          const total = p.spec.containers.length;
          const ports = p.spec.containers.flatMap(c => c.ports ?? []);
          return (
            <ListItemButton
              key={id}
              selected={props.selected === id}
              onClick={() => props.onSelect(p)}
              sx={{
                borderLeft: `3px solid ${SEVERITY_COLOR[quickHealth(p)]}`,
                '&.Mui-selected': { bgcolor: alpha(kindStyle('Pod').color, SELECTED_ALPHA) },
              }}
            >
              <Box minWidth={0} flex={1}>
                <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }} noWrap>
                  {p.metadata.name}
                </Typography>
                <Typography variant="caption" color="text.secondary" noWrap component="div">
                  {p.metadata.namespace} · {p.status?.podIP ?? p.status?.phase}
                </Typography>
              </Box>
              <Box display="flex" gap={GAP_XS} alignItems="center" flexShrink={0} ml={GAP_SM}>
                <Tooltip title={`${total} container(s)`}>
                  <Chip size="small" variant="outlined" label={total} />
                </Tooltip>
                {ports.slice(0, LIST_PORTS).map(x => (
                  <Chip
                    key={`${x.containerPort}${x.protocol}`}
                    size="small"
                    label={x.containerPort}
                    sx={{
                      bgcolor: alpha(kindStyle('Deployment').color, SELECTED_ALPHA),
                      fontSize: FONT_XS,
                    }}
                  />
                ))}
              </Box>
            </ListItemButton>
          );
        })}
      </List>
      {filtered.length > LIST_LIMIT && (
        <Typography
          variant="caption"
          color="text.secondary"
          component="div"
          px={GAP_MD}
          py={GAP_SM}
        >
          Showing the first {LIST_LIMIT} of {filtered.length.toLocaleString()}: refine the search.
        </Typography>
      )}
    </Panel>
  );
}

function ContainersTab({ v }: { v: PodView }) {
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            {[
              'Container',
              'Role',
              'Image',
              'State',
              'Restarts',
              'Probes',
              'Command',
              'Env refs',
            ].map(h => (
              <TableCell key={h}>{h}</TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {v.containers.map(c => (
            <TableRow key={c.name}>
              <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{c.name}</TableCell>
              <TableCell>{ROLE_LABEL[c.role]}</TableCell>
              <TableCell>
                <Mono>{c.image}</Mono>
                <Typography variant="caption" color="text.secondary" component="div">
                  {c.digest ? `digest ${c.digest.slice(0, DIGEST_CHARS)}…` : 'no digest in status'}
                  {c.pullPolicy ? ` · pull ${c.pullPolicy}` : ''}
                </Typography>
              </TableCell>
              <TableCell>
                <SeverityChip severity={c.stateSeverity} label={c.state} />
              </TableCell>
              <TableCell>
                {c.restarts}
                {c.lastTermination && (
                  <Typography variant="caption" color="text.secondary" component="div">
                    last: {c.lastTermination}
                  </Typography>
                )}
              </TableCell>
              <TableCell>
                {(['startup', 'readiness', 'liveness'] as const).map(k => (
                  <Typography key={k} variant="caption" component="div">
                    <b>{k}</b>: {c.probes[k] ?? '—'}
                  </Typography>
                ))}
              </TableCell>
              <TableCell>{c.command ? <Mono>{c.command}</Mono> : 'image default'}</TableCell>
              <TableCell>{c.envRefs}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}

function PortsTab({ v, incoming }: { v: PodView; incoming: ReturnType<typeof incomingPaths> }) {
  const rows = v.containers.flatMap(c =>
    c.ports.map(p => {
      const via = incoming.flatMap(path =>
        (path.service.spec?.ports ?? [])
          .filter(sp => {
            const t = sp.targetPort ?? sp.port;
            return t === p.port || t === p.name || String(t) === String(p.port);
          })
          .map(
            sp =>
              `${path.service.metadata.name}:${sp.port}${
                sp.nodePort ? ` (NodePort ${sp.nodePort})` : ''
              }`
          )
      );
      return { c: c.name, p, via };
    })
  );
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            {[
              'Container',
              'Port name',
              'Container port',
              'Protocol',
              'Host port',
              'Exposed by Service (configured)',
            ].map(h => (
              <TableCell key={h}>{h}</TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {!rows.length && (
            <TableRow>
              <TableCell colSpan={6}>No container declares a port.</TableCell>
            </TableRow>
          )}
          {rows.map(r => (
            <TableRow key={`${r.c}-${r.p.port}-${r.p.protocol}`}>
              <TableCell>{r.c}</TableCell>
              <TableCell>{r.p.name ?? '—'}</TableCell>
              <TableCell>{r.p.port}</TableCell>
              <TableCell>{r.p.protocol}</TableCell>
              <TableCell>
                {r.p.hostPort ?? (v.pod.spec.hostNetwork ? `${r.p.port} (hostNetwork)` : '—')}
              </TableCell>
              <TableCell>{r.via.length ? r.via.join(', ') : 'not exposed by a Service'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
        Declared ports only. A process can listen on ports it does not declare, and a declared port
        is not proof that anything listens on it.
      </Typography>
    </Box>
  );
}

const VOLUME_OBJ_KIND: Record<string, string> = {
  persistentVolumeClaim: 'PersistentVolumeClaim',
  configMap: 'ConfigMap',
  secret: 'Secret',
};

function VolumesTab({ v }: { v: PodView }) {
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          {['Volume', 'Type', 'Source', 'Mounted by'].map(h => (
            <TableCell key={h}>{h}</TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        {!v.volumes.length && (
          <TableRow>
            <TableCell colSpan={4}>No volumes.</TableCell>
          </TableRow>
        )}
        {v.volumes.map(vol => (
          <TableRow key={vol.name}>
            <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{vol.name}</TableCell>
            <TableCell>{VOLUME_LABEL[vol.type]}</TableCell>
            <TableCell>
              {VOLUME_OBJ_KIND[vol.type] ? (
                <ObjLink
                  kind={VOLUME_OBJ_KIND[vol.type]}
                  namespace={v.namespace}
                  name={vol.source}
                />
              ) : (
                vol.source || '—'
              )}
            </TableCell>
            <TableCell>
              {vol.mountedBy.length
                ? vol.mountedBy.map(m => (
                    <Typography key={`${m.container}${m.path}`} variant="body2">
                      {m.container}: <Mono>{m.path}</Mono> (
                      {m.readOnly ? 'read-only' : 'read-write'})
                    </Typography>
                  ))
                : 'not mounted'}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function SecurityTab({ v }: { v: PodView }) {
  const yes = (b: boolean | undefined) => (b ? 'Yes' : 'No');
  return (
    <Box display="flex" flexDirection="column" gap={GAP_LG}>
      <FindingList findings={v.security} empty="No security concerns detected in the spec." />
      <Box sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              {[
                'Container',
                'runAsNonRoot',
                'runAsUser',
                'Privileged',
                'Priv. escalation',
                'Read-only root FS',
                'Capabilities',
                'Seccomp',
              ].map(h => (
                <TableCell key={h}>{h}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {v.containers.map(c => (
              <TableRow key={c.name}>
                <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{c.name}</TableCell>
                <TableCell>{yes(c.security.runAsNonRoot)}</TableCell>
                <TableCell>{c.security.runAsUser ?? '—'}</TableCell>
                <TableCell>{yes(c.security.privileged)}</TableCell>
                <TableCell>
                  {c.security.allowPrivilegeEscalation === false ? 'No' : 'Allowed'}
                </TableCell>
                <TableCell>{yes(c.security.readOnlyRootFilesystem)}</TableCell>
                <TableCell>
                  {[
                    ...(c.security.capabilities?.add ?? []).map(x => `+${x}`),
                    ...(c.security.capabilities?.drop ?? []).map(x => `-${x}`),
                  ].join(' ') || '—'}
                </TableCell>
                <TableCell>{c.security.seccompProfile?.type ?? '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
      <Typography variant="caption" color="text.secondary">
        Effective values: container securityContext overrides the pod-level one field by field. Pod
        level: hostNetwork {yes(v.pod.spec.hostNetwork)}, hostPID {yes(v.pod.spec.hostPID)}, hostIPC{' '}
        {yes(v.pod.spec.hostIPC)}, fsGroup {v.pod.spec.securityContext?.fsGroup ?? '—'},
        ServiceAccount {v.serviceAccount}.
      </Typography>
    </Box>
  );
}

export function PodInspector() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const [params, setParams] = useQueryParams();
  const [tab, setTab] = useState<TabId>('architecture');
  const pods = s.pods ?? [];
  const wantNs = params.get('ns');
  const wantName = params.get('name');
  const pod =
    pods.find(p => p.metadata.namespace === wantNs && p.metadata.name === wantName) ??
    (wantName
      ? undefined
      : pods.find(p => quickHealth(p) === 'ok' && p.spec.containers.length > 1) ?? pods[0]);
  const selectedId = pod ? `${pod.metadata.namespace}/${pod.metadata.name}` : null;

  const idx = useMemo(() => serviceIndex(s), [s]);
  const routes = useMemo(() => allRouteEdges(s), [s]);
  const owners = useMemo(() => ownerIndex(s), [s]);
  const detail = useMemo(() => {
    if (!pod) return null;
    const metrics = (s.podMetrics ?? []).find(
      m => m.metadata.namespace === pod.metadata.namespace && m.metadata.name === pod.metadata.name
    );
    const incoming = incomingPaths(pod, s.services, idx, routes);
    const view = viewPod(pod, metrics, {
      total: incoming.length,
      asReady: incoming.filter(i => i.endpointReady).length,
    });
    return {
      view,
      incoming,
      outgoing: outgoingTargets(pod, s.services, s.networkPolicies),
      isolation: isolationOf(pod, s.networkPolicies),
      chain: ownerChain(pod, owners),
    };
  }, [pod, s, idx, routes, owners]);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.pods} state={state} />
      {!pods.length && !state.initialLoading && (
        <EmptyState icon="mdi:cube-off-outline" title="No pods to show">
          {state.lists.pods?.message ?? 'The cluster has no pods, or they cannot be listed.'}
        </EmptyState>
      )}
      {pods.length > 0 && (
        <Box
          display="grid"
          gap={SECTION_GAP}
          gridTemplateColumns={{ xs: '1fr', md: `${LIST_WIDTH}px minmax(0, 1fr)` }}
          alignItems="start"
        >
          <PodList
            pods={pods}
            selected={selectedId}
            onSelect={p => setParams({ ns: p.metadata.namespace, name: p.metadata.name })}
          />
          {!detail ? (
            <Panel>
              <EmptyState icon="mdi:cube-scan" title="Pod not found">
                {wantNs}/{wantName} is not in the list (deleted, or no permission). Pick another
                pod.
              </EmptyState>
            </Panel>
          ) : (
            <Box minWidth={0} display="flex" flexDirection="column" gap={SECTION_GAP}>
              <Panel>
                <Box display="flex" alignItems="center" gap={GAP_SM} flexWrap="wrap" pt={GAP_SM}>
                  <Icon icon="mdi:cube-outline" width={TITLE_ICON} color={kindStyle('Pod').color} />
                  <Typography
                    variant="h6"
                    sx={{ fontWeight: WEIGHT_BOLD, overflowWrap: 'anywhere' }}
                  >
                    {detail.view.name}
                  </Typography>
                  <SeverityChip severity={detail.view.health} label={detail.view.phase} />
                  <Box flex={1} />
                  <ObjLink kind="Pod" namespace={detail.view.namespace} name={detail.view.name}>
                    Open in Headlamp
                  </ObjLink>
                </Box>
                <Box display="flex" gap={GAP_SM} flexWrap="wrap" mt={GAP_SM}>
                  <Chip size="small" label={`Namespace: ${detail.view.namespace}`} />
                  <Chip size="small" label={`Node: ${detail.view.node ?? 'unscheduled'}`} />
                  <Chip size="small" label={`Pod IP: ${detail.view.ips.join(', ') || '—'}`} />
                  <Chip size="small" label={`Age: ${formatAge(pod?.metadata.creationTimestamp)}`} />
                  {detail.chain.length > 0 && (
                    <Chip
                      size="small"
                      label={`Owner: ${detail.chain.map(c => `${c.kind}/${c.name}`).join(' → ')}`}
                    />
                  )}
                </Box>
                <Tabs
                  value={tab}
                  onChange={(_, t: TabId) => setTab(t)}
                  variant="scrollable"
                  scrollButtons="auto"
                  sx={{ mt: GAP_SM }}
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
              </Panel>
              <Box
                display="grid"
                gap={SECTION_GAP}
                gridTemplateColumns={{ xs: '1fr', xl: `minmax(0, 1fr) ${SIDE_WIDTH}px` }}
                alignItems="start"
              >
                <Box minWidth={0}>
                  {tab === 'architecture' && (
                    <PodArchitecture
                      view={detail.view}
                      incoming={detail.incoming}
                      outgoing={detail.outgoing}
                      isolation={detail.isolation}
                    />
                  )}
                  {tab !== 'architecture' && (
                    <Panel>
                      <Box pt={GAP_SM}>
                        {tab === 'containers' && <ContainersTab v={detail.view} />}
                        {tab === 'ports' && <PortsTab v={detail.view} incoming={detail.incoming} />}
                        {tab === 'volumes' && <VolumesTab v={detail.view} />}
                        {tab === 'security' && <SecurityTab v={detail.view} />}
                        {tab === 'events' && (
                          <ObjectEvents
                            kind="Pod"
                            namespace={detail.view.namespace}
                            name={detail.view.name}
                          />
                        )}
                      </Box>
                    </Panel>
                  )}
                </Box>
                <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
                  <Panel title="Pod summary" icon="mdi:information-outline">
                    <KeyValues
                      rows={[
                        ['Containers', detail.view.containers.filter(c => c.role === 'app').length],
                        [
                          'Init / sidecars',
                          `${detail.view.containers.filter(c => c.role === 'init').length} / ${
                            detail.view.containers.filter(c => c.role === 'sidecar').length
                          }`,
                        ],
                        ['Restarts', detail.view.restarts],
                        ['QoS class', detail.view.qos ?? '—'],
                        [
                          'Service account',
                          <ObjLink
                            key="sa"
                            kind="ServiceAccount"
                            namespace={detail.view.namespace}
                            name={detail.view.serviceAccount}
                          />,
                        ],
                        ['Host network', detail.view.pod.spec.hostNetwork ? 'Yes' : 'No'],
                        [
                          'Node selector',
                          Object.entries(detail.view.pod.spec.nodeSelector ?? {})
                            .map(([k, x]) => `${k}=${x}`)
                            .join(', ') || '—',
                        ],
                        ['Tolerations', (detail.view.pod.spec.tolerations ?? []).length],
                        ['Priority class', detail.view.pod.spec.priorityClassName ?? '—'],
                        [
                          'Network policies',
                          detail.isolation.policies.length
                            ? detail.isolation.policies.map(p => p.metadata.name).join(', ')
                            : 'none (not isolated)',
                        ],
                      ]}
                    />
                  </Panel>
                  <Panel
                    title="Diagnostics"
                    icon="mdi:stethoscope"
                    subtitle="Computed from the Pod spec, status and related objects"
                  >
                    <Box display="flex" flexDirection="column" gap={GAP_SM}>
                      {detail.view.checks.map(c => (
                        <Box key={c.id} display="flex" gap={GAP_SM} alignItems="flex-start">
                          <Box pt={0.25}>
                            <SeverityIcon severity={c.severity} />
                          </Box>
                          <Box minWidth={0}>
                            <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                              {c.label}
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              component="div"
                              sx={{ overflowWrap: 'anywhere' }}
                            >
                              {c.detail}
                            </Typography>
                          </Box>
                        </Box>
                      ))}
                    </Box>
                  </Panel>
                </Box>
              </Box>
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
