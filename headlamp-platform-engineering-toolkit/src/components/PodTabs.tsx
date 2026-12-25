/**
 * Detail tabs of the Pod Inspector: the complete port chain with its evidence layers, the
 * container ↔ volume map, Pod security (Pod Security Standards, host namespaces, ServiceAccount
 * token, per-container contexts), container lifecycle with restart history, DNS and
 * NetworkPolicy evaluation, and the four-class diagnostics panel.
 */
import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Chip,
  Collapse,
  FormControlLabel,
  Paper,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { EventRow } from '../api/useObjectEvents';
import { CLASS_LABEL, CLASS_ORDER, Diagnosis, DiagnosisClass } from '../model/diagnostics';
import { plural, Severity } from '../model/findings';
import { durationText, Lifecycle, Termination } from '../model/lifecycle';
import { describePolicy } from '../model/netpol';
import { PodView, ROLE_LABEL, VOLUME_LABEL } from '../model/podArch';
import { DnsView, PolicyView } from '../model/podNetwork';
import { ENDPOINT_TEXT, EndpointState, PortChain, PortHop } from '../model/podPorts';
import { effectiveContexts, PssResult, TokenInfo } from '../model/podSecurity';
import { shadowedMounts, VolumeRow } from '../model/podVolumes';
import { ROUTES } from '../resources';
import { EventsTimeline } from './EventsTimeline';
import {
  FONT_XS,
  GAP_LG,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_SM,
  ICON_XS,
  MS_PER_SECOND,
  RADIUS,
  WEIGHT_BOLD,
} from './layout';
import { kindStyle, NEUTRAL, SEVERITY_COLOR } from './palette';
import { KeyValues, ModuleLink, Mono, ObjLink, Pill, SeverityChip, SeverityIcon } from './ui';

const SOFT = 0.08;
const BAR = 3;
const SAMPLE = 8;
const TOOLTIP_PODS = 16;
const SERVICE_ROWS = 64;

function Heading({ children, icon }: { children: React.ReactNode; icon: string }) {
  return (
    <Box display="flex" alignItems="center" gap={GAP_XS} mb={GAP_SM} mt={GAP_SM}>
      <Icon icon={icon} width={ICON_SM} />
      <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }}>
        {children}
      </Typography>
    </Box>
  );
}

function SimpleTable(props: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            {props.head.map(h => (
              <TableCell key={h} sx={{ whiteSpace: 'nowrap' }}>
                {h}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {!props.rows.length && (
            <TableRow>
              <TableCell colSpan={props.head.length}>
                <Typography variant="body2" color="text.secondary">
                  {props.empty}
                </Typography>
              </TableCell>
            </TableRow>
          )}
          {props.rows.map((r, i) => (
            <TableRow key={i}>
              {r.map((cell, j) => (
                <TableCell key={j} sx={{ verticalAlign: 'top' }}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Ports & exposure

const EVIDENCE_LAYERS: Array<{
  id: string;
  label: string;
  detail: string;
  color: string;
  icon: string;
}> = [
  {
    id: 'declared',
    label: 'Declared',
    detail: 'Container spec lists the port. Not proof that a process listens.',
    color: kindStyle('Pod').color,
    icon: 'mdi:file-document-outline',
  },
  {
    id: 'configured',
    label: 'Configured',
    detail: 'A Service port whose targetPort resolves to this Pod.',
    color: kindStyle('Service').color,
    icon: 'mdi:cog-outline',
  },
  {
    id: 'verified',
    label: 'Verified endpoint',
    detail: 'The endpoint controller lists this Pod in the Service’s EndpointSlices.',
    color: SEVERITY_COLOR.ok,
    icon: 'mdi:check-decagram-outline',
  },
  {
    id: 'observed',
    label: 'Observed traffic',
    detail: 'Not available: the toolkit reads no flow telemetry.',
    color: NEUTRAL,
    icon: 'mdi:eye-off-outline',
  },
];

const ENDPOINT_SEVERITY: Record<EndpointState, Severity> = {
  ready: 'ok',
  serving: 'info',
  terminating: 'info',
  'not-ready': 'warning',
  'no-port': 'error',
  absent: 'warning',
};

function EvidenceLegend() {
  return (
    <Box
      display="grid"
      gap={GAP_SM}
      gridTemplateColumns="repeat(auto-fill, minmax(220px, 1fr))"
      mb={GAP_MD}
    >
      {EVIDENCE_LAYERS.map(l => (
        <Paper
          key={l.id}
          variant="outlined"
          sx={{
            p: GAP_SM,
            borderRadius: RADIUS,
            borderLeft: `${BAR}px solid ${l.color}`,
            bgcolor: alpha(l.color, SOFT),
          }}
        >
          <Box display="flex" alignItems="center" gap={GAP_XS} color={l.color}>
            <Icon icon={l.icon} width={ICON_SM} />
            <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
              {l.label}
            </Typography>
          </Box>
          <Typography variant="caption" color="text.secondary">
            {l.detail}
          </Typography>
        </Paper>
      ))}
    </Box>
  );
}

function hopEntry(h: PortHop): React.ReactNode {
  const parts: string[] = [];
  if (h.external.length) parts.push(...h.external.map(a => `${a}:${h.servicePort.port}`));
  if (h.lbPending) parts.push('LoadBalancer address pending');
  if (h.nodePort) parts.push(`<node>:${h.nodePort}`);
  return parts.length ? (
    <Box display="flex" flexDirection="column">
      {parts.map(p => (
        <Mono key={p}>{p}</Mono>
      ))}
      {h.externalTrafficPolicy === 'Local' && (
        <Typography variant="caption" color="text.secondary">
          externalTrafficPolicy Local: only nodes running a ready endpoint answer
        </Typography>
      )}
    </Box>
  ) : (
    <Typography variant="caption" color="text.secondary">
      cluster-internal
    </Typography>
  );
}

function hopRow(h: PortHop, ns: string): React.ReactNode[] {
  return [
    hopEntry(h),
    <Box key="svc">
      <ModuleLink route={ROUTES.services} query={{ ns, name: h.service.metadata.name }}>
        {h.service.metadata.name}
      </ModuleLink>
      <Typography variant="caption" color="text.secondary" component="div">
        {h.type} {h.clusterIP ?? ''}
      </Typography>
    </Box>,
    <Mono key="p">
      {h.servicePort.port}/{h.servicePort.protocol ?? 'TCP'}
      {h.servicePort.name ? ` (${h.servicePort.name})` : ''}
    </Mono>,
    <Mono key="t">{h.targetPort}</Mono>,
    h.containerPort === null ? (
      <SeverityChip key="c" severity="error" label="name not found" />
    ) : (
      <Box key="c">
        <Mono>
          {h.container ?? '?'}:{h.containerPort}
        </Mono>
        {!h.declared && (
          <Typography variant="caption" color="text.secondary" component="div">
            not declared
          </Typography>
        )}
      </Box>
    ),
    <SeverityChip
      key="e"
      severity={ENDPOINT_SEVERITY[h.endpoint]}
      label={ENDPOINT_TEXT[h.endpoint]}
    />,
  ];
}

export function PortsTab({ v, chain }: { v: PodView; chain: PortChain }) {
  const unexposed = chain.declared.filter(d => !d.hops.length);
  return (
    <Box>
      <EvidenceLegend />
      <Heading icon="mdi:transit-connection-variant">
        Service → Pod port chain ({plural(chain.hops.length, 'Service port')})
      </Heading>
      <SimpleTable
        head={[
          'External / NodePort',
          'Service',
          'Service port',
          'targetPort',
          'Container port',
          'Endpoint (verified)',
        ]}
        rows={chain.hops.map(h => hopRow(h, v.namespace))}
        empty="No Service selects this Pod."
      />
      <Heading icon="mdi:ethernet">Declared container ports ({chain.declared.length})</Heading>
      <SimpleTable
        head={['Container', 'Port', 'Name', 'Host port', 'Reached by']}
        rows={chain.declared.map(d => [
          d.container,
          <Pill key="p" color={kindStyle('Pod').color}>
            {d.port}/{d.protocol}
          </Pill>,
          d.name ?? '—',
          d.hostPort ?? (v.pod.spec.hostNetwork ? `${d.port} (hostNetwork)` : '—'),
          d.hops.length
            ? d.hops.map(h => `${h.service.metadata.name}:${h.servicePort.port}`).join(', ')
            : 'no Service',
        ])}
        empty="No container declares a port."
      />
      {unexposed.length > 0 && (
        <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
          {plural(unexposed.length, 'declared port')} not targeted by any Service: reachable only by
          Pod IP
          {v.pod.spec.hostNetwork ? ' or node IP (hostNetwork)' : ''}.
        </Typography>
      )}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Volumes

const VOLUME_OBJ_KIND: Record<string, string> = {
  persistentVolumeClaim: 'PersistentVolumeClaim',
  configMap: 'ConfigMap',
  secret: 'Secret',
};

function AccessPill({ access, by }: { access: 'RO' | 'RW'; by?: string }) {
  return (
    <Pill
      color={access === 'RO' ? SEVERITY_COLOR.info : SEVERITY_COLOR.warning}
      title={by ? `read-only because of the ${by}` : 'read-write'}
    >
      {access}
    </Pill>
  );
}

function SourceCell({ r, ns }: { r: VolumeRow; ns: string }) {
  return (
    <Box>
      {r.source.refName && VOLUME_OBJ_KIND[r.type] ? (
        <ObjLink kind={VOLUME_OBJ_KIND[r.type]} namespace={ns} name={r.source.refName} icon />
      ) : null}
      {r.source.missing && <SeverityChip severity="error" label="missing" />}
      {r.source.unverified && (
        <Tooltip title="The list could not be read, so existence is not checked">
          <span>
            <SeverityChip severity="info" label="not verified" />
          </span>
        </Tooltip>
      )}
      {r.source.lines.map(l => (
        <Typography
          key={l}
          variant="caption"
          color="text.secondary"
          component="div"
          sx={{ overflowWrap: 'anywhere' }}
        >
          {l}
        </Typography>
      ))}
    </Box>
  );
}

export function VolumesTab({ v, rows }: { v: PodView; rows: VolumeRow[] }) {
  const [mode, setMode] = useState<'volume' | 'container'>('volume');
  const [system, setSystem] = useState(false);
  const shown = rows.filter(r => system || !r.system);
  const shadows = shadowedMounts(rows);
  const byContainer = v.containers.map(c => ({
    c,
    mounts: rows.flatMap(r => r.mounts.filter(m => m.container === c.name).map(m => ({ r, m }))),
  }));
  return (
    <Box>
      <Box display="flex" gap={GAP_MD} alignItems="center" flexWrap="wrap" mb={GAP_SM}>
        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, m) => m && setMode(m)}>
          <ToggleButton value="volume" sx={{ textTransform: 'none' }}>
            By volume
          </ToggleButton>
          <ToggleButton value="container" sx={{ textTransform: 'none' }}>
            By container
          </ToggleButton>
        </ToggleButtonGroup>
        <FormControlLabel
          control={
            <Switch size="small" checked={system} onChange={e => setSystem(e.target.checked)} />
          }
          label={<Typography variant="body2">Show ServiceAccount token volume</Typography>}
        />
      </Box>
      {shadows.map(s => (
        <Typography key={`${s.outer}${s.inner}`} variant="body2" color="warning.main">
          {s.container}: {s.inner} is mounted inside {s.outer}; the inner mount hides that part of
          the outer volume.
        </Typography>
      ))}
      {mode === 'volume' && (
        <SimpleTable
          head={['Volume', 'Type', 'Source', 'Mounted by (container → path)']}
          rows={shown.map(r => [
            <Typography key="n" variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
              {r.name}
            </Typography>,
            VOLUME_LABEL[r.type],
            <SourceCell key="s" r={r} ns={v.namespace} />,
            r.mounts.length || r.devices.length ? (
              <Box key="m" display="flex" flexDirection="column" gap={GAP_XS}>
                {r.mounts.map(m => (
                  <Box
                    key={`${m.container}${m.path}`}
                    display="flex"
                    gap={GAP_XS}
                    alignItems="center"
                    flexWrap="wrap"
                  >
                    <AccessPill access={m.access} by={m.readOnlyBy} />
                    <Typography variant="body2">{m.container}</Typography>→<Mono>{m.path}</Mono>
                    {m.subPath && <Chip size="small" label={`subPath ${m.subPath}`} />}
                    {m.subPathExpr && <Chip size="small" label={`subPathExpr ${m.subPathExpr}`} />}
                    {m.propagation && <Chip size="small" label={m.propagation} />}
                  </Box>
                ))}
                {r.devices.map(d => (
                  <Typography key={d.path} variant="body2">
                    {d.container} → block device <Mono>{d.path}</Mono>
                  </Typography>
                ))}
              </Box>
            ) : (
              <SeverityChip key="m" severity="info" label="not mounted" />
            ),
          ])}
          empty="No volumes."
        />
      )}
      {mode === 'container' && (
        <SimpleTable
          head={['Container', 'Role', 'Mounts (path ← volume)']}
          rows={byContainer.map(({ c, mounts }) => [
            <Typography key="n" variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
              {c.name}
            </Typography>,
            ROLE_LABEL[c.role],
            mounts.length ? (
              <Box key="m" display="flex" flexDirection="column" gap={GAP_XS}>
                {mounts
                  .filter(x => system || !x.r.system)
                  .map(({ r, m }) => (
                    <Box
                      key={`${r.name}${m.path}`}
                      display="flex"
                      gap={GAP_XS}
                      alignItems="center"
                      flexWrap="wrap"
                    >
                      <AccessPill access={m.access} by={m.readOnlyBy} />
                      <Mono>{m.path}</Mono>← {r.name} ({VOLUME_LABEL[r.type]}
                      {r.source.refName ? ` ${r.source.refName}` : ''})
                      {m.subPath ? ` · subPath ${m.subPath}` : ''}
                    </Box>
                  ))}
              </Box>
            ) : (
              'no mounts'
            ),
          ])}
          empty="No containers."
        />
      )}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Security

const PSS_SEVERITY: Record<string, Severity> = {
  restricted: 'ok',
  baseline: 'info',
  privileged: 'warning',
};
const yes = (b: boolean | undefined) => (b ? 'Yes' : 'No');

export function SecurityTab(props: { v: PodView; pss: PssResult; token: TokenInfo }) {
  const { v, pss, token } = props;
  const spec = v.pod.spec;
  const cs = effectiveContexts(v.pod);
  const nsLabels = pss.namespace;
  return (
    <Box display="flex" flexDirection="column" gap={GAP_LG}>
      <Box display="grid" gap={GAP_MD} gridTemplateColumns="repeat(auto-fill, minmax(300px, 1fr))">
        <Paper variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
          <Heading icon="mdi:shield-check-outline">Pod Security Standard</Heading>
          <Box display="flex" gap={GAP_SM} alignItems="center" mb={GAP_SM}>
            <SeverityChip severity={PSS_SEVERITY[pss.level]} label={`Meets: ${pss.level}`} />
          </Box>
          <KeyValues
            rows={[
              [
                'Namespace enforce',
                nsLabels ? nsLabels.enforce ?? 'not set (privileged)' : 'namespace not readable',
              ],
              [
                'Namespace audit / warn',
                nsLabels ? `${nsLabels.audit ?? '—'} / ${nsLabels.warn ?? '—'}` : '—',
              ],
            ]}
          />
          <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
            Evaluated from the spec with the Pod Security Admission rules; node-level enforcement
            (seccomp defaults, AppArmor, SELinux) is not visible in the API.
          </Typography>
        </Paper>
        <Paper variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
          <Heading icon="mdi:server-security">Pod level</Heading>
          <KeyValues
            rows={[
              [
                'hostNetwork / hostPID / hostIPC',
                `${yes(spec.hostNetwork)} / ${yes(spec.hostPID)} / ${yes(spec.hostIPC)}`,
              ],
              ['User namespace (hostUsers)', spec.hostUsers === false ? 'isolated' : 'host users'],
              ['shareProcessNamespace', yes(spec.shareProcessNamespace)],
              ['fsGroup', spec.securityContext?.fsGroup ?? '—'],
              [
                'supplementalGroups',
                (spec.securityContext?.supplementalGroups ?? []).join(', ') || '—',
              ],
              [
                'Sysctls',
                (spec.securityContext?.sysctls ?? []).map(s => `${s.name}=${s.value}`).join(', ') ||
                  '—',
              ],
              ['Runtime class', spec.runtimeClassName ?? 'default'],
            ]}
          />
        </Paper>
        <Paper variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
          <Heading icon="mdi:account-key-outline">ServiceAccount</Heading>
          <KeyValues
            rows={[
              [
                'Name',
                <ObjLink
                  key="sa"
                  kind="ServiceAccount"
                  namespace={v.namespace}
                  name={token.serviceAccount}
                />,
              ],
              ['Token mounted', token.mounted ? `yes (${token.volume})` : 'no'],
              [
                'automountServiceAccountToken',
                token.podSetting === undefined ? 'not set on the Pod' : String(token.podSetting),
              ],
              [
                'Token lifetime',
                token.expirationSeconds
                  ? durationText(token.expirationSeconds * MS_PER_SECOND)
                  : '—',
              ],
              ['Mounted in', token.containers.join(', ') || '—'],
              [
                'Image pull secrets',
                (spec.imagePullSecrets ?? []).map(s => s.name).join(', ') || '—',
              ],
            ]}
          />
        </Paper>
      </Box>
      <Box>
        <Heading icon="mdi:alert-outline">
          Pod Security Standard violations ({pss.violations.length})
        </Heading>
        <SimpleTable
          head={['Level', 'Check', 'Detail']}
          rows={pss.violations.map(x => [
            <SeverityChip
              key="l"
              severity={x.level === 'baseline' ? 'warning' : 'info'}
              label={x.level}
            />,
            x.check,
            x.detail,
          ])}
          empty="None: the Pod meets the restricted profile."
        />
      </Box>
      <Box>
        <Heading icon="mdi:shield-account-outline">Effective container security context</Heading>
        <SimpleTable
          head={[
            'Container',
            'Privileged',
            'User / group',
            'Non-root',
            'Escalation',
            'RO root FS',
            'Capabilities',
            'Seccomp',
            'AppArmor / SELinux',
          ]}
          rows={cs.map(c => [
            <Typography key="n" variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
              {c.name}
            </Typography>,
            c.sc.privileged ? <SeverityChip key="p" severity="error" label="privileged" /> : 'No',
            `${c.sc.runAsUser ?? 'image'} / ${c.sc.runAsGroup ?? 'image'}`,
            c.sc.runAsNonRoot ? 'enforced' : 'not set',
            c.sc.allowPrivilegeEscalation === false ? 'blocked' : 'allowed',
            yes(c.sc.readOnlyRootFilesystem),
            <Box key="c" display="flex" gap={GAP_XS} flexWrap="wrap">
              {(c.sc.capabilities?.add ?? []).map(x => (
                <Pill key={`+${x}`} color={SEVERITY_COLOR.warning}>
                  +{x}
                </Pill>
              ))}
              {(c.sc.capabilities?.drop ?? []).map(x => (
                <Pill key={`-${x}`} color={NEUTRAL}>
                  -{x}
                </Pill>
              ))}
              {!c.sc.capabilities?.add?.length &&
                !c.sc.capabilities?.drop?.length &&
                'runtime default'}
            </Box>,
            c.sc.seccompProfile?.type ?? 'not set',
            [c.sc.appArmorProfile?.type, c.sc.seLinuxOptions?.type].filter(Boolean).join(' / ') ||
              '—',
          ])}
          empty="No containers."
        />
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Lifecycle

function TerminationBlock({ t, title }: { t: Termination; title: string }) {
  const certainty = {
    reported: 'reported by Kubernetes',
    possible: 'likely meaning of the exit code',
    unknown: 'cause not reported by Kubernetes',
  }[t.meaning.certainty];
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {title}
      </Typography>
      <Box display="flex" gap={GAP_SM} alignItems="center" flexWrap="wrap">
        <SeverityChip severity={t.meaning.severity} label={t.meaning.label} />
        <Typography variant="body2">exit {t.exitCode ?? '?'}</Typography>
        {t.reason && t.reason !== t.meaning.label && (
          <Chip size="small" label={`reason ${t.reason}`} />
        )}
        <Typography variant="caption" color="text.secondary">
          {certainty}
        </Typography>
      </Box>
      <Typography variant="body2" color="text.secondary">
        {t.meaning.detail}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        {t.startedAt ? new Date(t.startedAt).toLocaleString() : '?'} →{' '}
        {t.finishedAt ? new Date(t.finishedAt).toLocaleString() : '?'} · ran {durationText(t.ranMs)}
      </Typography>
      {t.message && (
        <Box
          component="pre"
          sx={{
            fontSize: FONT_XS,
            whiteSpace: 'pre-wrap',
            m: 0,
            mt: GAP_XS,
            color: 'text.secondary',
          }}
        >
          {t.message}
        </Box>
      )}
    </Box>
  );
}

const CONDITION_ORDER = [
  'PodScheduled',
  'PodReadyToStartContainers',
  'Initialized',
  'ContainersReady',
  'Ready',
];

export function LifecycleTab(props: {
  v: PodView;
  lifecycles: Map<string, Lifecycle>;
  events: EventRow[];
}) {
  const { v } = props;
  const many = v.containers.length > SAMPLE;
  const [open, setOpen] = useState<Set<string>>(
    () =>
      new Set(
        v.containers
          .filter(c => !many || c.restarts > 0 || c.stateSeverity === 'error')
          .map(c => c.name)
      )
  );
  const conds = [...(v.pod.status?.conditions ?? [])].sort(
    (a, b) => CONDITION_ORDER.indexOf(a.type) - CONDITION_ORDER.indexOf(b.type)
  );
  const podEvents = props.events.filter(e => !e.container);
  return (
    <Box display="flex" flexDirection="column" gap={GAP_LG}>
      <Box>
        <Heading icon="mdi:timeline-check-outline">Pod conditions</Heading>
        <Box display="flex" gap={GAP_SM} flexWrap="wrap">
          {conds.map(c => (
            <Tooltip key={c.type} title={c.message ?? c.reason ?? ''}>
              <Paper variant="outlined" sx={{ px: GAP_SM, py: GAP_XS, borderRadius: RADIUS }}>
                <Box display="flex" alignItems="center" gap={GAP_XS}>
                  <SeverityIcon severity={c.status === 'True' ? 'ok' : 'warning'} />
                  <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                    {c.type}
                  </Typography>
                </Box>
                <Typography variant="caption" color="text.secondary">
                  {c.lastTransitionTime ? new Date(c.lastTransitionTime).toLocaleString() : '—'}
                  {c.reason ? ` · ${c.reason}` : ''}
                </Typography>
              </Paper>
            </Tooltip>
          ))}
        </Box>
      </Box>
      <Box display="flex" flexDirection="column" gap={GAP_SM}>
        <Heading icon="mdi:restart">Containers ({v.containers.length})</Heading>
        {v.containers.map(c => {
          const life = props.lifecycles.get(c.name);
          const isOpen = open.has(c.name);
          return (
            <Paper
              key={c.name}
              variant="outlined"
              sx={{
                borderRadius: RADIUS,
                borderLeft: `${BAR}px solid ${SEVERITY_COLOR[c.stateSeverity]}`,
              }}
            >
              <Box
                display="flex"
                gap={GAP_SM}
                alignItems="center"
                px={GAP_MD}
                py={GAP_SM}
                role="button"
                sx={{ cursor: 'pointer' }}
                onClick={() => {
                  const next = new Set(open);
                  if (isOpen) next.delete(c.name);
                  else next.add(c.name);
                  setOpen(next);
                }}
              >
                <Icon icon={isOpen ? 'mdi:chevron-down' : 'mdi:chevron-right'} width={ICON_SM} />
                <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                  {c.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {ROLE_LABEL[c.role]}
                </Typography>
                <Box flex={1} />
                <Typography variant="caption" color="text.secondary">
                  {plural(life?.restarts ?? 0, 'restart')} ·{' '}
                  {plural(life?.events.length ?? 0, 'event')}
                </Typography>
                <SeverityChip severity={c.stateSeverity} label={life?.current.text ?? c.state} />
              </Box>
              <Collapse in={isOpen} unmountOnExit>
                <Box
                  px={GAP_MD}
                  pb={GAP_MD}
                  display="grid"
                  gap={GAP_MD}
                  gridTemplateColumns={{ xs: '1fr', md: '1fr 1fr' }}
                >
                  <Box display="flex" flexDirection="column" gap={GAP_MD}>
                    <KeyValues
                      rows={[
                        ['Current', life?.current.text ?? '—'],
                        [
                          'Since',
                          life?.current.since
                            ? `${new Date(life.current.since).toLocaleString()} (${durationText(
                                Date.now() - Date.parse(life.current.since)
                              )})`
                            : '—',
                        ],
                        ['Restart policy', life?.restartPolicy ?? '—'],
                        [
                          'postStart / preStop',
                          `${life?.hooks.postStart ?? '—'} / ${life?.hooks.preStop ?? '—'}`,
                        ],
                        ['Termination message', life?.terminationMessagePolicy ?? '—'],
                      ]}
                    />
                    {life?.now && <TerminationBlock t={life.now} title="Current run ended" />}
                    {life?.last && (
                      <TerminationBlock
                        t={life.last}
                        title="Previous run (cause of the last restart)"
                      />
                    )}
                    {!life?.last && !life?.now && (
                      <Typography variant="body2" color="text.secondary">
                        No termination recorded. Kubernetes keeps only the last one; older restarts
                        appear in events while they last.
                      </Typography>
                    )}
                  </Box>
                  <Box>
                    <Typography variant="caption" color="text.secondary">
                      Events for this container
                    </Typography>
                    <EventsTimeline
                      rows={life?.events ?? []}
                      empty="No events recorded for this container (events expire after about an hour)."
                    />
                  </Box>
                </Box>
              </Collapse>
            </Paper>
          );
        })}
      </Box>
      <Box>
        <Heading icon="mdi:timeline-clock-outline">
          Pod events not tied to a container ({podEvents.length})
        </Heading>
        <EventsTimeline rows={podEvents} />
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// DNS & NetworkPolicy

function ResolverLines({ title, lines }: { title: string; lines: DnsView['nameservers'] }) {
  return (
    <Box display="flex" gap={GAP_SM} alignItems="baseline" flexWrap="wrap">
      <Mono>{title}</Mono>
      {lines.length ? (
        lines.map(l => (
          <Tooltip key={l.value + l.source} title={l.source}>
            <Box
              component="span"
              color={l.known ? 'text.primary' : 'text.secondary'}
              fontStyle={l.known ? undefined : 'italic'}
            >
              <Mono>{l.value}</Mono>
            </Box>
          </Tooltip>
        ))
      ) : (
        <Typography variant="caption" color="text.secondary">
          none
        </Typography>
      )}
    </Box>
  );
}

export function NetworkTab(props: { v: PodView; dns: DnsView; policy: () => PolicyView }) {
  const { v, dns } = props;
  const policy = useMemo(() => props.policy(), [props]);
  const [deniedOnly, setDeniedOnly] = useState(false);
  const services = policy.services.filter(s => !deniedOnly || !s.verdict.allowed);
  const allowed = policy.services.filter(s => s.verdict.allowed).length;
  return (
    <Box display="flex" flexDirection="column" gap={GAP_LG}>
      <Box display="grid" gap={GAP_MD} gridTemplateColumns={{ xs: '1fr', md: '1fr 1fr' }}>
        <Paper variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
          <Heading icon="mdi:dns-outline">Resolver (predicted /etc/resolv.conf)</Heading>
          <Typography variant="body2" mb={GAP_SM}>
            dnsPolicy <b>{dns.policy}</b>
            {dns.fallback && ' → behaves as Default because of hostNetwork'}
          </Typography>
          <Paper
            variant="outlined"
            sx={{ p: GAP_SM, borderRadius: RADIUS, bgcolor: 'action.hover' }}
          >
            <ResolverLines title="nameserver" lines={dns.nameservers} />
            <ResolverLines title="search" lines={dns.searches} />
            <ResolverLines title="options" lines={dns.options} />
          </Paper>
          <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
            Built from the Pod spec and the kube-dns Service. Italic values are not visible in the
            API.
            {dns.domainAssumed &&
              ' Cluster domain "cluster.local" is assumed (change it in settings).'}
          </Typography>
        </Paper>
        <Paper variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
          <Heading icon="mdi:card-account-details-outline">Names and DNS reachability</Heading>
          <KeyValues
            rows={[
              ['Hostname', <Mono key="h">{dns.hostname}</Mono>],
              [
                'Stable FQDN',
                dns.fqdn ? (
                  <Mono key="f">{dns.fqdn}</Mono>
                ) : (
                  dns.subdomainProblem ?? 'none (no subdomain + headless Service)'
                ),
              ],
              [
                'Pod A record',
                dns.podRecord ? (
                  <Tooltip
                    key="p"
                    title="Only when CoreDNS runs with the pods option (not visible in the API)"
                  >
                    <span>
                      <Mono>{dns.podRecord}</Mono> (if enabled)
                    </span>
                  </Tooltip>
                ) : (
                  '—'
                ),
              ],
              ['Host aliases', dns.hostAliases.join('; ') || '—'],
              ...dns.egress.map(
                e =>
                  [
                    `DNS egress ${e.protocol}/53`,
                    e.verdict ? (
                      <Tooltip key={e.protocol} title={e.verdict.explanation}>
                        <span>
                          <SeverityChip
                            severity={e.verdict.allowed ? 'ok' : 'error'}
                            label={e.verdict.allowed ? 'allowed by policy' : 'blocked by policy'}
                          />
                        </span>
                      </Tooltip>
                    ) : (
                      e.reason ?? 'not evaluated'
                    ),
                  ] as [string, React.ReactNode]
              ),
            ]}
          />
        </Paper>
      </Box>
      <Paper variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
        <Heading icon="mdi:shield-lock-outline">NetworkPolicies selecting this Pod</Heading>
        <Box display="flex" gap={GAP_SM} flexWrap="wrap" mb={GAP_SM}>
          <SeverityChip
            severity={policy.ingressIsolatedBy.length ? 'ok' : 'info'}
            label={policy.ingressIsolatedBy.length ? 'Ingress isolated' : 'Ingress open'}
          />
          <SeverityChip
            severity={policy.egressIsolatedBy.length ? 'ok' : 'info'}
            label={policy.egressIsolatedBy.length ? 'Egress isolated' : 'Egress open'}
          />
        </Box>
        {[...new Set([...policy.ingressIsolatedBy, ...policy.egressIsolatedBy])].map(p => (
          <Box key={p.metadata.name} mb={GAP_SM}>
            <ObjLink
              kind="NetworkPolicy"
              namespace={p.metadata.namespace}
              name={p.metadata.name}
              icon
            />
            {describePolicy(p).map((r, i) => (
              <Typography key={i} variant="body2" color="text.secondary" sx={{ pl: GAP_LG }}>
                {r.direction === 'ingress' ? 'Allow in from' : 'Allow out to'} {r.peers} on{' '}
                {r.ports}
              </Typography>
            ))}
          </Box>
        ))}
        {!policy.ingressIsolatedBy.length && !policy.egressIsolatedBy.length && (
          <Typography variant="body2" color="text.secondary">
            No NetworkPolicy selects this Pod: all traffic is allowed in both directions (if the CNI
            enforces policies at all).
          </Typography>
        )}
      </Paper>
      <Box>
        <Heading icon="mdi:login-variant">
          Who may connect to each declared port ({plural(policy.evaluatedPods, 'running Pod')}{' '}
          evaluated)
        </Heading>
        <SimpleTable
          head={['Port', 'Allowed sources', 'Denied', 'Allowed by']}
          rows={policy.ports.map(p => [
            <Mono key="p">
              {p.container}:{p.port}/{p.protocol}
            </Mono>,
            <Tooltip
              key="a"
              title={p.allowedPods
                .slice(0, TOOLTIP_PODS)
                .map(x => `${x.metadata.namespace}/${x.metadata.name}`)
                .join(', ')}
            >
              <span>
                {plural(p.allowedPods.length, 'Pod')}
                {p.allowedPods.length > 0 &&
                  ` (${[...new Set(p.allowedPods.map(x => x.metadata.namespace))]
                    .slice(0, SAMPLE)
                    .join(', ')})`}
              </span>
            </Tooltip>,
            p.deniedPods,
            p.allowedBy.join(', ') || (policy.ingressIsolatedBy.length ? '—' : 'not isolated'),
          ])}
          empty="No declared ports."
        />
      </Box>
      <Box>
        <Box display="flex" alignItems="center" gap={GAP_MD} flexWrap="wrap">
          <Heading icon="mdi:logout-variant">
            Services this Pod may reach ({allowed} of {policy.services.length} allowed)
          </Heading>
          <FormControlLabel
            control={
              <Switch
                size="small"
                checked={deniedOnly}
                onChange={e => setDeniedOnly(e.target.checked)}
              />
            }
            label={<Typography variant="body2">Denied only</Typography>}
          />
        </Box>
        <SimpleTable
          head={['Service', 'Port', 'Verdict', 'Why']}
          rows={services.slice(0, SERVICE_ROWS).map(s => [
            <ModuleLink
              key="s"
              route={ROUTES.services}
              query={{ ns: s.service.metadata.namespace, name: s.service.metadata.name }}
            >
              {s.service.metadata.namespace}/{s.service.metadata.name}
            </ModuleLink>,
            `${s.port}/${s.protocol}`,
            <SeverityChip
              key="v"
              severity={s.verdict.allowed ? 'ok' : 'error'}
              label={s.verdict.allowed ? 'allowed' : 'denied'}
            />,
            <Typography key="w" variant="caption" color="text.secondary">
              {s.verdict.explanation}
            </Typography>,
          ])}
          empty="No Service with a running backend."
        />
        <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
          Static evaluation of NetworkPolicy objects against one running backend per Service. It
          assumes the CNI enforces NetworkPolicy and is not observed traffic.
        </Typography>
      </Box>
      {v.pod.spec.hostNetwork && (
        <Typography variant="body2" color="warning.main">
          hostNetwork Pods are not subject to Pod-level NetworkPolicy isolation on most CNIs.
        </Typography>
      )}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Diagnostics panel

const CLASS_STYLE: Record<DiagnosisClass, { icon: string; color: string }> = {
  failure: { icon: 'mdi:alert-octagon', color: SEVERITY_COLOR.error },
  risk: { icon: 'mdi:alert', color: SEVERITY_COLOR.warning },
  observation: { icon: 'mdi:information', color: SEVERITY_COLOR.info },
  unknown: { icon: 'mdi:help-circle', color: NEUTRAL },
};

export function DiagnosticsPanel(props: {
  items: Diagnosis[];
  onContainer: (name: string) => void;
}) {
  const [hidden, setHidden] = useState<Set<DiagnosisClass>>(new Set(['unknown']));
  return (
    <Box display="flex" flexDirection="column" gap={GAP_MD}>
      {CLASS_ORDER.map(cls => {
        const list = props.items.filter(d => d.cls === cls);
        const st = CLASS_STYLE[cls];
        const isHidden = hidden.has(cls);
        return (
          <Box key={cls}>
            <Box
              display="flex"
              alignItems="center"
              gap={GAP_XS}
              color={st.color}
              role="button"
              sx={{ cursor: 'pointer' }}
              onClick={() => {
                const next = new Set(hidden);
                if (isHidden) next.delete(cls);
                else next.add(cls);
                setHidden(next);
              }}
            >
              <Icon icon={isHidden ? 'mdi:chevron-right' : 'mdi:chevron-down'} width={ICON_SM} />
              <Icon icon={st.icon} width={ICON_SM} />
              <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                {CLASS_LABEL[cls]} ({list.length})
              </Typography>
            </Box>
            <Collapse in={!isHidden}>
              <Box display="flex" flexDirection="column" gap={GAP_SM} mt={GAP_XS} pl={GAP_LG}>
                {!list.length && (
                  <Typography variant="caption" color="text.secondary">
                    None
                  </Typography>
                )}
                {list.map(d => (
                  <Box key={d.id} minWidth={0}>
                    <Typography
                      variant="body2"
                      sx={{ fontWeight: WEIGHT_BOLD, overflowWrap: 'anywhere' }}
                    >
                      {d.title}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      component="div"
                      sx={{ overflowWrap: 'anywhere' }}
                    >
                      {d.detail}
                    </Typography>
                    <Box display="flex" gap={GAP_XS} alignItems="center">
                      <Icon icon="mdi:magnify-scan" width={ICON_XS} color={NEUTRAL} />
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ fontStyle: 'italic' }}
                      >
                        {d.evidence}
                      </Typography>
                      {d.container && (
                        <Typography
                          variant="caption"
                          color="primary"
                          role="button"
                          sx={{ cursor: 'pointer', ml: 'auto' }}
                          onClick={() => props.onContainer(d.container!)}
                        >
                          open {d.container}
                        </Typography>
                      )}
                    </Box>
                  </Box>
                ))}
              </Box>
            </Collapse>
          </Box>
        );
      })}
    </Box>
  );
}
