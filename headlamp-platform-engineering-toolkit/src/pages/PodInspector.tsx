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
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useCallback, useMemo, useState } from 'react';
import { useObjectEvents } from '../api/useObjectEvents';
import { useSnapshot } from '../api/useSnapshot';
import { ContainerExplorer } from '../components/ContainerExplorer';
import { ObjectEvents } from '../components/EventsTimeline';
import {
  FONT_XS,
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
  DiagnosticsPanel,
  LifecycleTab,
  NetworkTab,
  PortsTab,
  SecurityTab,
  VolumesTab,
} from '../components/PodTabs';
import {
  EmptyState,
  KeyValues,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  useQueryParams,
} from '../components/ui';
import { formatAge } from '../model/age';
import { CLASS_COUNT, CLASS_ORDER, diagnose } from '../model/diagnostics';
import { imageIntel } from '../model/images';
import { lifecycleOf } from '../model/lifecycle';
import { isolationOf } from '../model/netpol';
import { ownerChain, ownerIndex } from '../model/owners';
import { viewPod } from '../model/podArch';
import { dnsView, policyView } from '../model/podNetwork';
import { portChain } from '../model/podPorts';
import { podSecurityStandard, tokenInfo } from '../model/podSecurity';
import { incomingPaths, outgoingTargets } from '../model/podTraffic';
import { volumeRows } from '../model/podVolumes';
import { allRouteEdges } from '../model/routing';
import { serviceIndex } from '../model/services';
import { SnapshotKey } from '../model/snapshot';
import { Pod } from '../model/types';
import { ROUTES } from '../resources';
import { DEFAULT_SETTINGS, useSettings } from '../settings';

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
  'configMaps',
  'secrets',
  'pvcs',
  'pvs',
];

const LIST_LIMIT = 200;
const LIST_WIDTH = 330;
const LIST_HEIGHT = 'calc(100vh - 260px)';
const SIDE_WIDTH = 330;
const SELECTED_ALPHA = 0.12;
const LIST_PORTS = 2;
const TAB_H = 40;
const TITLE_ICON = 26;

type TabId =
  | 'architecture'
  | 'containers'
  | 'ports'
  | 'volumes'
  | 'security'
  | 'lifecycle'
  | 'network'
  | 'events';
const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'architecture', label: 'Architecture', icon: 'mdi:sitemap-outline' },
  { id: 'containers', label: 'Containers', icon: 'mdi:docker' },
  { id: 'ports', label: 'Ports & Exposure', icon: 'mdi:ethernet' },
  { id: 'volumes', label: 'Volumes', icon: 'mdi:database-outline' },
  { id: 'security', label: 'Security', icon: 'mdi:shield-outline' },
  { id: 'lifecycle', label: 'Lifecycle', icon: 'mdi:restart' },
  { id: 'network', label: 'DNS & Policy', icon: 'mdi:dns-outline' },
  { id: 'events', label: 'Events', icon: 'mdi:timeline-clock-outline' },
];
const DIM = 0.5;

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

const DIAG_PREVIEW_CLASSES = 3;

export function PodInspector() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const settings = useSettings();
  const [params, setParams] = useQueryParams();
  const tab = (TABS.find(t => t.id === params.get('tab'))?.id ?? 'architecture') as TabId;
  const setTab = (t: TabId) => setParams({ tab: t === 'architecture' ? undefined : t });
  const selectedContainer = params.get('c') ?? undefined;
  const pods = s.pods ?? [];
  const wantNs = params.get('ns');
  const wantName = params.get('name');
  const pod =
    pods.find(p => p.metadata.namespace === wantNs && p.metadata.name === wantName) ??
    (wantName
      ? undefined
      : pods.find(p => quickHealth(p) === 'ok' && p.spec.containers.length > 1) ?? pods[0]);
  const selectedId = pod ? `${pod.metadata.namespace}/${pod.metadata.name}` : null;
  const events = useObjectEvents('Pod', pod?.metadata.namespace, pod?.metadata.name ?? null);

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
    const specs = [
      ...(pod.spec.initContainers ?? []).map(c => ({ c, init: true })),
      ...pod.spec.containers.map(c => ({ c, init: false })),
      ...(pod.spec.ephemeralContainers ?? []).map(c => ({ c, init: false })),
    ];
    const statuses = [
      ...(pod.status?.initContainerStatuses ?? []),
      ...(pod.status?.containerStatuses ?? []),
      ...(pod.status?.ephemeralContainerStatuses ?? []),
    ];
    const lifecycles = new Map(
      specs.map(({ c, init }) => [
        c.name,
        lifecycleOf(
          c,
          statuses.find(x => x.name === c.name),
          pod,
          init,
          events.rows
        ),
      ])
    );
    const images = new Map(
      specs.map(({ c }) => {
        const st = statuses.find(x => x.name === c.name);
        return [c.name, imageIntel(c.image ?? '', c.imagePullPolicy, st?.image, st?.imageID)];
      })
    );
    const chain = portChain(pod, s.services, idx);
    const volumes = volumeRows(pod, s);
    const pss = podSecurityStandard(pod, s.namespaces);
    const token = tokenInfo(pod);
    const domainAssumed = settings.clusterDomain === DEFAULT_SETTINGS.clusterDomain;
    const dns = dnsView(pod, s, idx, settings.clusterDomain, domainAssumed);
    const diagnoses = diagnose({
      view,
      lifecycles,
      images,
      chain,
      volumes,
      pss,
      token,
      dns,
      events: events.error ? null : events.rows,
      metricsAvailable: s.podMetrics !== null,
    });
    return {
      view,
      incoming,
      outgoing: outgoingTargets(pod, s.services, s.networkPolicies),
      isolation: isolationOf(pod, s.networkPolicies),
      chain,
      volumes,
      lifecycles,
      images,
      pss,
      token,
      dns,
      diagnoses,
      owners: ownerChain(pod, owners),
    };
  }, [pod, s, idx, routes, owners, events.rows, events.error, settings.clusterDomain]);
  const policy = useCallback(() => policyView(pod!, s, idx), [pod, s, idx]);
  const openContainer = (name: string) => setParams({ tab: 'containers', c: name });
  const counts = detail
    ? CLASS_ORDER.slice(0, DIAG_PREVIEW_CLASSES).map(cls => ({
        cls,
        n: detail.diagnoses.filter(d => d.cls === cls).length,
      }))
    : [];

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
            onSelect={p =>
              setParams({ ns: p.metadata.namespace, name: p.metadata.name, c: undefined })
            }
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
                  {counts.map(c => (
                    <Chip
                      key={c.cls}
                      size="small"
                      variant="outlined"
                      label={`${c.n} ${CLASS_COUNT[c.cls][c.n === 1 ? 0 : 1]}`}
                      sx={{ opacity: c.n ? 1 : DIM }}
                    />
                  ))}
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
                  <Chip size="small" label={`${detail.view.containers.length} containers`} />
                  {detail.owners.length > 0 && (
                    <Chip
                      size="small"
                      label={`Owner: ${detail.owners.map(c => `${c.kind}/${c.name}`).join(' → ')}`}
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
                      onOpenContainer={openContainer}
                    />
                  )}
                  {tab !== 'architecture' && (
                    <Panel>
                      <Box pt={GAP_SM}>
                        {tab === 'containers' && (
                          <ContainerExplorer
                            key={detail.view.name}
                            view={detail.view}
                            images={detail.images}
                            lifecycles={detail.lifecycles}
                            chain={detail.chain}
                            selected={selectedContainer}
                            onSelect={c => setParams({ c })}
                          />
                        )}
                        {tab === 'ports' && <PortsTab v={detail.view} chain={detail.chain} />}
                        {tab === 'volumes' && <VolumesTab v={detail.view} rows={detail.volumes} />}
                        {tab === 'security' && (
                          <SecurityTab v={detail.view} pss={detail.pss} token={detail.token} />
                        )}
                        {tab === 'lifecycle' && (
                          <LifecycleTab
                            key={detail.view.name}
                            v={detail.view}
                            lifecycles={detail.lifecycles}
                            events={events.rows}
                          />
                        )}
                        {tab === 'network' && (
                          <NetworkTab v={detail.view} dns={detail.dns} policy={policy} />
                        )}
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
                  <Panel
                    title="Diagnostics"
                    icon="mdi:stethoscope"
                    subtitle="Confirmed failures are reported by Kubernetes; risks come from the spec"
                  >
                    <DiagnosticsPanel items={detail.diagnoses} onContainer={openContainer} />
                  </Panel>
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
                        ['Pod Security', `meets ${detail.pss.level}`],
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
                </Box>
              </Box>
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
