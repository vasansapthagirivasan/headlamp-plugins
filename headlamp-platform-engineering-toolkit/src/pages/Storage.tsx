import { Icon } from '@iconify/react';
import { ApiProxy, K8s } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  Chip,
  LinearProgress,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { toEventRows } from '../api/useObjectEvents';
import { useSnapshot } from '../api/useSnapshot';
import { EventsTimeline } from '../components/EventsTimeline';
import { GraphBox, GraphLink, LayeredGraph } from '../components/LayeredGraph';
import {
  GAP_MD,
  GAP_SM,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { kindStyle, SEVERITY_COLOR, USAGE_COLOR } from '../components/palette';
import {
  FindingList,
  KeyValues,
  ModuleLink,
  Mono,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import { classifyApiError } from '../model/errors';
import { SEVERITY_RANK } from '../model/findings';
import { formatMemory, formatPercent, percent } from '../model/quantity';
import { SnapshotKey } from '../model/snapshot';
import {
  classFindings,
  missingClaims,
  PvcView,
  viewClasses,
  viewPvcs,
  viewPvs,
} from '../model/storage';
import { ROUTES } from '../resources';

const KEYS: SnapshotKey[] = [
  'pvcs',
  'pvs',
  'storageClasses',
  'csiDrivers',
  'csiNodes',
  'volumeAttachments',
  'pods',
  'events',
];
type TabId = 'claims' | 'volumes' | 'classes' | 'mounts';
const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'claims', label: 'Claims', icon: 'mdi:database-outline' },
  { id: 'volumes', label: 'Volumes', icon: 'mdi:harddisk' },
  { id: 'classes', label: 'Classes & CSI', icon: 'mdi:database-settings-outline' },
  { id: 'mounts', label: 'Mount map', icon: 'mdi:folder-network-outline' },
];
const TAB_H = 40;
const BAR_H = 6;
const FULL = 100;
const USAGE_WARN = 80;
const USAGE_CRIT = 90;
const USAGE_W = 140;
const FINDING_MAX = 360;

interface Usage {
  used: number;
  capacity: number;
}

interface StatsSummary {
  pods?: Array<{
    volume?: Array<{
      pvcRef?: { name: string; namespace: string };
      usedBytes?: number;
      capacityBytes?: number;
    }>;
  }>;
}

/** Volume usage from the kubelet summary API (needs nodes/proxy, which is powerful: opt-in). */
function useVolumeUsage() {
  const cluster = K8s.useCluster();
  const [usage, setUsage] = useState<Map<string, Usage> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = async (nodes: string[]) => {
    setLoading(true);
    setError(null);
    const out = new Map<string, Usage>();
    const results = await Promise.allSettled(
      nodes.map(
        n =>
          ApiProxy.request(
            `/api/v1/nodes/${encodeURIComponent(n)}/proxy/stats/summary`,
            { cluster },
            false,
            true
          ) as Promise<StatsSummary>
      )
    );
    results.forEach(r => {
      if (r.status !== 'fulfilled') return;
      (r.value.pods ?? [])
        .flatMap(p => p.volume ?? [])
        .forEach(v => {
          if (v.pvcRef && v.usedBytes !== undefined && v.capacityBytes)
            out.set(`${v.pvcRef.namespace}/${v.pvcRef.name}`, {
              used: v.usedBytes,
              capacity: v.capacityBytes,
            });
        });
    });
    const failed = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
    if (failed.length)
      setError(
        classifyApiError(failed[0].reason) === 'forbidden'
          ? 'No permission for nodes/proxy: volume usage needs get on nodes/proxy.'
          : `${failed.length} of ${nodes.length} node(s) did not answer.`
      );
    setUsage(out);
    setLoading(false);
  };
  return { usage, error, loading, load };
}

function usageColor(pct: number): string {
  if (pct >= USAGE_CRIT) return SEVERITY_COLOR.error;
  return pct >= USAGE_WARN ? SEVERITY_COLOR.warning : USAGE_COLOR.used;
}

function UsageBar({ u }: { u: Usage | undefined }) {
  if (!u)
    return (
      <Typography variant="caption" color="text.secondary">
        —
      </Typography>
    );
  const pct = percent(u.used, u.capacity) ?? 0;
  const color = usageColor(pct);
  return (
    <Tooltip
      title={`${formatMemory(u.used)} used of ${formatMemory(
        u.capacity
      )} filesystem capacity (kubelet)`}
    >
      <Box width={USAGE_W}>
        <Typography variant="caption">
          {formatMemory(u.used)} ({formatPercent(pct)})
        </Typography>
        <LinearProgress
          variant="determinate"
          value={Math.min(FULL, pct)}
          sx={{ height: BAR_H, borderRadius: 1, '& .MuiLinearProgress-bar': { bgcolor: color } }}
        />
      </Box>
    </Tooltip>
  );
}

function volumeBox(v: PvcView): GraphBox[] {
  if (v.pv)
    return [
      {
        id: 'pv',
        kind: 'PersistentVolume',
        title: v.pv.metadata.name,
        subtitle: `${v.pv.status?.phase ?? ''} · ${v.pv.spec?.persistentVolumeReclaimPolicy ?? ''}`,
      },
    ];
  const name = v.pvc.spec?.volumeName;
  return name ? [{ id: 'pv', kind: 'PersistentVolume', title: name, missing: true }] : [];
}

function classBox(v: PvcView): GraphBox[] {
  if (v.classResolved)
    return [
      {
        id: 'sc',
        kind: 'StorageClass',
        title: v.classResolved.metadata.name,
        subtitle: `${v.classResolved.provisioner} · ${
          v.classResolved.volumeBindingMode ?? 'Immediate'
        }`,
      },
    ];
  return v.className ? [{ id: 'sc', kind: 'StorageClass', title: v.className, missing: true }] : [];
}

function claimGraph(v: PvcView): { columns: GraphBox[][]; links: GraphLink[] } {
  const pvcId = `pvc:${v.name}`;
  const pods: GraphBox[] = v.mounts.map(m => ({
    id: `pod:${m.pod}`,
    kind: 'Pod',
    title: m.pod,
    subtitle:
      m.containers.map(c => `${c.container}:${c.path}${c.readOnly ? ' RO' : ''}`).join(', ') ||
      m.node,
  }));
  const pvc: GraphBox = {
    id: pvcId,
    kind: 'PersistentVolumeClaim',
    title: v.name,
    subtitle: `${v.phase} · ${formatMemory(v.requested)}`,
    severity: v.severity === 'ok' || v.severity === 'info' ? undefined : v.severity,
  };
  const pv = volumeBox(v);
  const sc = classBox(v);
  const links: GraphLink[] = [
    ...pods.map(p => ({ from: p.id, to: pvcId, label: 'mounts' })),
    ...pv.map(p => ({ from: pvcId, to: p.id, label: 'bound to' })),
    ...sc.map(c => ({ from: pv.length ? 'pv' : pvcId, to: c.id, label: 'class' })),
  ];
  return { columns: [pods, [pvc], pv, sc].filter(c => c.length), links };
}

function ClaimDetail({ v, usage }: { v: PvcView; usage?: Usage }) {
  const g = useMemo(() => claimGraph(v), [v]);
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP} mb={SECTION_GAP}>
      <Panel
        title={`PVC ${v.namespace}/${v.name}`}
        icon={kindStyle('PersistentVolumeClaim').icon}
        actions={
          <>
            <SeverityChip severity={v.severity} label={v.phase} />
            <ModuleLink
              route={ROUTES.dependencies}
              query={{ id: `PersistentVolumeClaim/${v.namespace}/${v.name}` }}
            >
              Dependencies
            </ModuleLink>
            <ObjLink kind="PersistentVolumeClaim" namespace={v.namespace} name={v.name}>
              Open
            </ObjLink>
          </>
        }
      >
        <LayeredGraph
          columns={g.columns}
          links={g.links}
          columnTitles={[
            v.mounts.length ? 'Pods' : '',
            'Claim',
            v.pvc.spec?.volumeName ? 'Volume' : '',
            v.className || v.classResolved ? 'Class' : '',
          ].filter(Boolean)}
          ariaLabel={`Storage chain of ${v.name}`}
        />
      </Panel>
      <Box
        display="grid"
        gap={SECTION_GAP}
        gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr 1fr' }}
        alignItems="start"
      >
        <Panel title="Claim" icon="mdi:information-outline">
          <KeyValues
            rows={[
              ['Requested', formatMemory(v.requested)],
              ['Capacity', formatMemory(v.capacity)],
              [
                'Used (kubelet)',
                usage
                  ? `${formatMemory(usage.used)} of ${formatMemory(usage.capacity)}`
                  : 'not loaded',
              ],
              ['Access modes', v.accessModes.join(', ') || '—'],
              ['Volume mode', v.volumeMode],
              ['Class', v.className ?? `(default) ${v.classResolved?.metadata.name ?? 'none'}`],
              [
                'Data source',
                v.pvc.spec?.dataSource
                  ? `${v.pvc.spec.dataSource.kind} ${v.pvc.spec.dataSource.name}`
                  : '—',
              ],
              [
                'Selected node',
                v.pvc.metadata.annotations?.['volume.kubernetes.io/selected-node'] ?? '—',
              ],
            ]}
          />
        </Panel>
        <Panel title="Findings" icon="mdi:stethoscope">
          <FindingList findings={v.findings} empty="Bound, mounted and consistent." />
        </Panel>
        <Panel title="Warning events" icon="mdi:timeline-alert-outline">
          <EventsTimeline rows={toEventRows(v.events)} empty="No warning events for this claim." />
        </Panel>
      </Box>
    </Box>
  );
}

export function Storage() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const [params, setParams] = useQueryParams();
  const tab = (TABS.find(t => t.id === params.get('tab'))?.id ?? 'claims') as TabId;
  const vu = useVolumeUsage();
  const pvcs = useMemo(() => viewPvcs(s), [s]);
  const pvs = useMemo(() => viewPvs(s), [s]);
  const classes = useMemo(() => viewClasses(s, pvcs), [s, pvcs]);
  const missing = useMemo(() => missingClaims(s), [s]);
  const scFindings = useMemo(() => classFindings(s), [s]);
  const selected = pvcs.find(
    p => p.namespace === params.get('ns') && p.name === params.get('name')
  );
  const sortRank = (p: PvcView) => -SEVERITY_RANK[p.severity];
  const nodes = useMemo(
    () => [...new Set((s.pods ?? []).map(p => p.spec.nodeName).filter((n): n is string => !!n))],
    [s.pods]
  );
  const pending = pvcs.filter(p => p.phase === 'Pending');
  const problems =
    pvcs.filter(p => p.severity === 'error').length +
    pvs.filter(p => p.severity === 'error').length +
    missing.length;
  const requested = pvcs.reduce((n, p) => n + (p.requested ?? 0), 0);

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        route={ROUTES.storage}
        state={state}
        actions={
          <Tooltip title="Reads /stats/summary from each node's kubelet through the API server (needs get on nodes/proxy)">
            <span>
              <Button
                size="small"
                variant="outlined"
                disabled={vu.loading || !nodes.length}
                onClick={() => vu.load(nodes)}
                startIcon={<Icon icon="mdi:gauge" width={ICON_SM} />}
              >
                {vu.usage ? 'Reload usage' : 'Load volume usage'}
              </Button>
            </span>
          </Tooltip>
        }
      />
      {vu.error && (
        <Alert severity="info" sx={{ mb: GAP_MD }}>
          {vu.error}
        </Alert>
      )}
      <TileGrid>
        <StatTile
          icon="mdi:database-outline"
          label="Claims"
          value={pvcs.length}
          sub={`${pvcs.filter(p => p.phase === 'Bound').length} bound · ${
            pending.length
          } pending · ${pvcs.filter(p => p.phase === 'Lost').length} lost`}
          accent={kindStyle('PersistentVolumeClaim').color}
          onClick={() => setParams({ tab: 'claims' })}
        />
        <StatTile
          icon="mdi:harddisk"
          label="Volumes"
          value={pvs.length}
          sub={`${pvs.filter(p => p.phase === 'Released').length} released · ${
            pvs.filter(p => p.phase === 'Available').length
          } available · ${pvs.filter(p => p.phase === 'Failed').length} failed`}
          accent={kindStyle('PersistentVolume').color}
          onClick={() => setParams({ tab: 'volumes' })}
        />
        <StatTile
          icon="mdi:database-settings-outline"
          label="Storage classes"
          value={classes.length}
          sub={`default: ${
            classes
              .filter(c => c.isDefault)
              .map(c => c.name)
              .join(', ') || 'none'
          }`}
          accent={kindStyle('StorageClass').color}
          onClick={() => setParams({ tab: 'classes' })}
        />
        <StatTile
          icon="mdi:sigma"
          label="Requested"
          value={formatMemory(requested)}
          sub="sum of claim requests"
          accent={kindStyle('PersistentVolume').color}
        />
        <StatTile
          icon="mdi:alert-octagon-outline"
          label="Problems"
          value={problems}
          sub="failed claims, volumes, missing claims"
          severity={problems ? 'error' : 'ok'}
        />
      </TileGrid>
      {selected && (
        <ClaimDetail v={selected} usage={vu.usage?.get(`${selected.namespace}/${selected.name}`)} />
      )}
      {(missing.length > 0 || scFindings.length > 0) && (
        <Box mb={SECTION_GAP}>
          <Panel title="Cluster findings" icon="mdi:stethoscope">
            <FindingList
              findings={[
                ...scFindings,
                ...missing.map(m => ({
                  severity: 'error' as const,
                  text: `PVC ${m.namespace}/${
                    m.claim
                  } does not exist but is mounted by ${m.pods.join(
                    ', '
                  )}: those pods cannot start.`,
                })),
              ]}
            />
          </Panel>
        </Box>
      )}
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
      {tab === 'claims' && (
        <Panel pad={false}>
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {[
                    'Claim',
                    'Namespace',
                    'Status',
                    'Class',
                    'Requested / capacity',
                    'Used',
                    'Access',
                    'Volume',
                    'Mounted by',
                    'Finding',
                  ].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {[...pvcs]
                  .sort((a, b) => sortRank(a) - sortRank(b) || a.name.localeCompare(b.name))
                  .map(p => (
                    <TableRow
                      key={`${p.namespace}/${p.name}`}
                      hover
                      selected={selected === p}
                      onClick={() => setParams({ ns: p.namespace, name: p.name })}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{p.name}</TableCell>
                      <TableCell>{p.namespace}</TableCell>
                      <TableCell>
                        <SeverityChip
                          severity={p.severity === 'info' ? 'ok' : p.severity}
                          label={p.phase}
                        />
                      </TableCell>
                      <TableCell>
                        {p.className ?? <i>{p.classResolved?.metadata.name ?? 'none'} (default)</i>}
                      </TableCell>
                      <TableCell>
                        {formatMemory(p.requested)} / {formatMemory(p.capacity)}
                      </TableCell>
                      <TableCell>
                        <UsageBar u={vu.usage?.get(`${p.namespace}/${p.name}`)} />
                      </TableCell>
                      <TableCell>
                        {p.accessModes
                          .map(m => m.replace('ReadWrite', 'RW').replace('ReadOnly', 'RO'))
                          .join(', ')}
                      </TableCell>
                      <TableCell>
                        {p.pv ? <ObjLink kind="PersistentVolume" name={p.pv.metadata.name} /> : '—'}
                      </TableCell>
                      <TableCell>
                        {p.mounts.length ? p.mounts.map(m => m.pod).join(', ') : '—'}
                      </TableCell>
                      <TableCell>
                        <Typography
                          variant="body2"
                          color="text.secondary"
                          noWrap
                          sx={{ maxWidth: FINDING_MAX }}
                        >
                          {p.findings[0]?.text ?? '—'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </Box>
        </Panel>
      )}
      {tab === 'volumes' && (
        <Panel pad={false}>
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {[
                    'Volume',
                    'Status',
                    'Capacity',
                    'Reclaim',
                    'Class',
                    'Claim',
                    'Source',
                    'Node affinity',
                    'Finding',
                  ].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {pvs.map(v => (
                  <TableRow key={v.name}>
                    <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>
                      <ObjLink kind="PersistentVolume" name={v.name} />
                    </TableCell>
                    <TableCell>
                      <SeverityChip
                        severity={v.severity === 'info' ? 'ok' : v.severity}
                        label={v.phase}
                      />
                    </TableCell>
                    <TableCell>{formatMemory(v.capacity)}</TableCell>
                    <TableCell>{v.reclaim}</TableCell>
                    <TableCell>{v.className || '—'}</TableCell>
                    <TableCell>
                      {v.claim ? (
                        <ModuleLink
                          route={ROUTES.storage}
                          query={{ ns: v.claim.split('/')[0], name: v.claim.split('/')[1] }}
                        >
                          {v.claim}
                        </ModuleLink>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      <Mono>{v.source}</Mono>
                    </TableCell>
                    <TableCell>
                      <Mono>{v.nodeAffinity}</Mono>
                    </TableCell>
                    <TableCell>{v.findings[0]?.text ?? '—'}</TableCell>
                  </TableRow>
                ))}
                {!pvs.length && (
                  <TableRow>
                    <TableCell colSpan={9}>
                      {s.pvs === null
                        ? 'PersistentVolumes could not be listed (cluster-scoped: needs list on persistentvolumes).'
                        : 'No PersistentVolumes.'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Box>
        </Panel>
      )}
      {tab === 'classes' && (
        <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
          <Panel title="Storage classes" icon={kindStyle('StorageClass').icon} pad={false}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {[
                    'Class',
                    'Provisioner',
                    'Binding',
                    'Expansion',
                    'Reclaim',
                    'Claims',
                    'Volumes',
                    'Requested',
                    'CSI',
                  ].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {classes.map(c => (
                  <TableRow key={c.name}>
                    <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>
                      {c.name} {c.isDefault && <Chip size="small" label="default" />}
                    </TableCell>
                    <TableCell>
                      <Mono>{c.provisioner}</Mono>
                    </TableCell>
                    <TableCell>{c.bindingMode}</TableCell>
                    <TableCell>{c.expansion ? 'allowed' : 'no'}</TableCell>
                    <TableCell>{c.reclaim}</TableCell>
                    <TableCell>{c.pvcs}</TableCell>
                    <TableCell>{c.pvs}</TableCell>
                    <TableCell>{formatMemory(c.requested)}</TableCell>
                    <TableCell>
                      {c.csi ? `driver on ${c.csi.nodes} node(s)` : 'not a CSI driver'}
                      {c.findings.length ? (
                        <Box color={SEVERITY_COLOR.warning}>{c.findings[0].text}</Box>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
          <Panel
            title={`CSI drivers (${(s.csiDrivers ?? []).length})`}
            icon={kindStyle('CSIDriver').icon}
          >
            {!(s.csiDrivers ?? []).length && (
              <Typography variant="body2" color="text.secondary">
                No CSIDriver objects (in-tree or out-of-tree provisioners only).
              </Typography>
            )}
            {(s.csiDrivers ?? []).map(d => {
              const nodesWith = (s.csiNodes ?? []).filter(n =>
                (n.spec?.drivers ?? []).some(x => x.name === d.metadata.name)
              );
              const limit = nodesWith
                .flatMap(n => n.spec?.drivers ?? [])
                .find(x => x.name === d.metadata.name)?.allocatable?.count;
              const attachments = (s.volumeAttachments ?? []).filter(
                a => a.spec?.attacher === d.metadata.name
              );
              return (
                <Box key={d.metadata.name} mb={GAP_SM}>
                  <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                    {d.metadata.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    attachRequired {String(d.spec?.attachRequired ?? true)} · podInfoOnMount{' '}
                    {String(!!d.spec?.podInfoOnMount)} · modes{' '}
                    {(d.spec?.volumeLifecycleModes ?? ['Persistent']).join(', ')} · on{' '}
                    {nodesWith.length} node(s){limit ? ` · max ${limit} volumes/node` : ''} ·{' '}
                    {attachments.length} attachment(s),{' '}
                    {attachments.filter(a => a.status?.attachError).length} failing
                  </Typography>
                </Box>
              );
            })}
          </Panel>
        </Box>
      )}
      {tab === 'mounts' && (
        <Panel pad={false}>
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  {[
                    'Pod',
                    'Container',
                    'Mount path',
                    'Mode',
                    'Claim',
                    'Volume',
                    'Class',
                    'Node',
                  ].map(h => (
                    <TableCell key={h}>{h}</TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {pvcs
                  .flatMap(p => p.mounts.flatMap(m => m.containers.map(c => ({ p, m, c }))))
                  .map(({ p, m, c }) => (
                    <TableRow key={`${p.namespace}/${m.pod}/${c.container}/${c.path}`}>
                      <TableCell>
                        <ModuleLink route={ROUTES.pods} query={{ ns: p.namespace, name: m.pod }}>
                          {p.namespace}/{m.pod}
                        </ModuleLink>
                      </TableCell>
                      <TableCell>{c.container}</TableCell>
                      <TableCell>
                        <Mono>{c.path}</Mono>
                      </TableCell>
                      <TableCell>{c.readOnly ? 'RO' : 'RW'}</TableCell>
                      <TableCell>
                        <ModuleLink
                          route={ROUTES.storage}
                          query={{ ns: p.namespace, name: p.name }}
                        >
                          {p.name}
                        </ModuleLink>
                      </TableCell>
                      <TableCell>{p.pv?.metadata.name ?? '—'}</TableCell>
                      <TableCell>{p.classResolved?.metadata.name ?? '—'}</TableCell>
                      <TableCell>{m.node ?? 'unscheduled'}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </Box>
        </Panel>
      )}
    </Box>
  );
}
