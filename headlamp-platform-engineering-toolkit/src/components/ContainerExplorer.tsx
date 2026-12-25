/**
 * Container explorer for Pods with any number of containers: search, role filters, a problems
 * filter, collapsible rows grouped by role, and a full detail view per container (image, runtime
 * state, ports and their Services, mounts, probes, resources, security, environment sources and
 * lifecycle hooks). Rows start collapsed when the Pod has many containers so 20+ stay readable.
 */
import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Button,
  Chip,
  Collapse,
  FormControlLabel,
  InputAdornment,
  Paper,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useMemo, useState } from 'react';
import { plural, Severity } from '../model/findings';
import { ImageIntel, shortDigest } from '../model/images';
import { durationText, Lifecycle } from '../model/lifecycle';
import { ContainerRole, ContainerView, PodView, ROLE_LABEL } from '../model/podArch';
import { PortChain } from '../model/podPorts';
import { formatCpu, formatMemory } from '../model/quantity';
import {
  FONT_XS,
  GAP_LG,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_SM,
  ICON_XS,
  RADIUS,
  WEIGHT_BOLD,
} from './layout';
import { kindStyle, NEUTRAL, SEVERITY_COLOR } from './palette';
import { ResourceMeter } from './ResourceMeter';
import { KeyValues, Mono, ObjLink, Pill, SeverityChip } from './ui';

/** Above this many containers, rows start collapsed. */
export const COLLAPSE_AT = 6;
const ROLES: ContainerRole[] = ['init', 'sidecar', 'app', 'ephemeral'];
const ROLE_ICON: Record<ContainerRole, string> = {
  init: 'mdi:numeric-1-box-outline',
  sidecar: 'mdi:motorbike',
  app: 'mdi:application-outline',
  ephemeral: 'mdi:bug-outline',
};
const ROLE_GROUP: Record<ContainerRole, string> = {
  init: 'Init containers · run once, in order, before the app',
  sidecar: 'Native sidecars · start first and run alongside the app',
  app: 'Application containers',
  ephemeral: 'Ephemeral debug containers',
};
const BAR = 3;
const SOFT = 0.08;
const DETAIL_MIN = 280;
const IMAGE_CHARS = 56;

const clip = (s: string, n: number) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s);

export const isProblem = (c: ContainerView) =>
  c.stateSeverity === 'error' || c.stateSeverity === 'warning' || c.restarts > 0;

function hay(c: ContainerView): string {
  return [
    c.name,
    c.image,
    c.state,
    ROLE_LABEL[c.role],
    ...c.ports.map(p => `${p.port} ${p.name ?? ''}`),
  ]
    .join(' ')
    .toLowerCase();
}

function Section(props: { title: string; icon: string; children: React.ReactNode }) {
  return (
    <Box minWidth={0}>
      <Box display="flex" alignItems="center" gap={GAP_XS} mb={GAP_XS} color="text.secondary">
        <Icon icon={props.icon} width={ICON_XS} />
        <Typography variant="caption" sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}>
          {props.title}
        </Typography>
      </Box>
      {props.children}
    </Box>
  );
}

const ENV_ICON: Record<string, string> = {
  value: 'mdi:form-textbox',
  configMap: 'mdi:file-cog-outline',
  secret: 'mdi:key-outline',
  field: 'mdi:code-braces',
  resource: 'mdi:speedometer',
  envFrom: 'mdi:import',
};

const runningDigestText = (img: ImageIntel) =>
  img.running.localIdOnly ? 'runtime reported a local image ID only' : 'not reported yet';

const READY_TEXT: Record<string, string> = { null: 'no status', true: 'yes', false: 'no' };

function ImageSection({ img, c }: { img?: ImageIntel; c: ContainerView }) {
  if (!img) return <Typography variant="body2">{c.image || '—'}</Typography>;
  return (
    <KeyValues
      rows={[
        ['Registry', `${img.registry}${img.registryImplicit ? ' (implied)' : ''}`],
        ['Repository', <Mono key="r">{img.repository}</Mono>],
        [
          'Tag',
          <Box key="t" display="flex" gap={GAP_XS} alignItems="center" flexWrap="wrap">
            <Mono>{img.tag || '(digest only)'}</Mono>
            {img.tagImplicit && !img.specDigest && (
              <SeverityChip severity="warning" label="implicit latest" />
            )}
            {img.mutable && img.tag && !img.tagImplicit && (
              <Tooltip title="A tag can be moved to another image; only a digest pins it.">
                <span>
                  <SeverityChip severity="info" label="mutable" />
                </span>
              </Tooltip>
            )}
          </Box>,
        ],
        [
          'Pinned digest',
          img.specDigest ? <Mono key="d">{shortDigest(img.specDigest)}</Mono> : 'not pinned',
        ],
        [
          'Running digest',
          img.running.digest ? (
            <Tooltip key="rd" title={img.running.digest}>
              <span>
                <Mono>{shortDigest(img.running.digest)}</Mono>
                {img.digestMismatch && <SeverityChip severity="error" label="differs from spec" />}
              </span>
            </Tooltip>
          ) : (
            runningDigestText(img)
          ),
        ],
        [
          'Image ID',
          img.running.imageID ? (
            <Mono key="id">{clip(img.running.imageID, IMAGE_CHARS)}</Mono>
          ) : (
            '—'
          ),
        ],
        [
          'Pull policy',
          `${img.pullPolicy}${img.pullPolicySource === 'default' ? ' (defaulted)' : ''}`,
        ],
        ...(img.statusImage
          ? [['Status image', <Mono key="si">{img.statusImage}</Mono>] as [string, React.ReactNode]]
          : []),
      ]}
    />
  );
}

function RuntimeSection({ c, life }: { c: ContainerView; life?: Lifecycle }) {
  const since = life?.current.since ? Date.parse(life.current.since) : NaN;
  return (
    <KeyValues
      rows={[
        ['State', <SeverityChip key="s" severity={c.stateSeverity} label={c.state} />],
        ['Ready', READY_TEXT[String(c.ready)]],
        [
          'Started',
          Number.isNaN(since)
            ? '—'
            : `${new Date(since).toLocaleString()} (${durationText(Date.now() - since)} ago)`,
        ],
        ['Restarts', c.restarts],
        [
          'Last termination',
          life?.last ? (
            <Tooltip key="lt" title={life.last.meaning.detail}>
              <span>
                {life.last.meaning.label} · exit {life.last.exitCode ?? '?'} · ran{' '}
                {durationText(life.last.ranMs)}
                {life.last.meaning.certainty === 'unknown' && ' · cause not reported'}
              </span>
            </Tooltip>
          ) : (
            'none'
          ),
        ],
        ...(c.waiting?.message
          ? [['Message', c.waiting.message] as [string, React.ReactNode]]
          : []),
        ...(c.target ? [['Targets', c.target] as [string, React.ReactNode]] : []),
      ]}
    />
  );
}

function PortsSection({ c, chain }: { c: ContainerView; chain: PortChain }) {
  const mine = chain.declared.filter(d => d.container === c.name);
  if (!mine.length)
    return (
      <Typography variant="body2" color="text.secondary">
        No declared ports
      </Typography>
    );
  return (
    <Box display="flex" flexDirection="column" gap={GAP_XS}>
      {mine.map(p => (
        <Box
          key={`${p.port}/${p.protocol}`}
          display="flex"
          gap={GAP_XS}
          alignItems="center"
          flexWrap="wrap"
        >
          <Pill color={p.hostPort ? SEVERITY_COLOR.warning : kindStyle('Pod').color}>
            {p.port}/{p.protocol}
          </Pill>
          {p.name && <Mono>{p.name}</Mono>}
          {p.hostPort && <Chip size="small" label={`hostPort ${p.hostPort}`} />}
          <Typography variant="caption" color="text.secondary">
            {p.hops.length
              ? `← ${p.hops
                  .map(h => `${h.service.metadata.name}:${h.servicePort.port}`)
                  .join(', ')}`
              : 'no Service targets it'}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

function ContainerDetail(props: {
  c: ContainerView;
  img?: ImageIntel;
  life?: Lifecycle;
  chain: PortChain;
  namespace: string;
}) {
  const { c } = props;
  return (
    <Box
      display="grid"
      gap={GAP_LG}
      gridTemplateColumns={`repeat(auto-fill, minmax(${DETAIL_MIN}px, 1fr))`}
      p={GAP_MD}
    >
      <Section title="Image" icon="mdi:docker">
        <ImageSection img={props.img} c={c} />
      </Section>
      <Section title="Runtime" icon="mdi:play-circle-outline">
        <RuntimeSection c={c} life={props.life} />
      </Section>
      <Section title="Ports (declared → Services)" icon="mdi:ethernet">
        <PortsSection c={c} chain={props.chain} />
      </Section>
      <Section title="Mounts" icon="mdi:folder-outline">
        {c.mounts.length ? (
          c.mounts.map(m => (
            <Typography
              key={`${m.volume}${m.path}`}
              variant="body2"
              sx={{ overflowWrap: 'anywhere' }}
            >
              <Mono>{m.path}</Mono> ← {m.volume} ({m.type})
              {m.subPath ? ` · subPath ${m.subPath}` : ''} · {m.readOnly ? 'RO' : 'RW'}
            </Typography>
          ))
        ) : (
          <Typography variant="body2" color="text.secondary">
            No mounts
          </Typography>
        )}
      </Section>
      <Section title="Probes" icon="mdi:heart-pulse">
        <KeyValues
          rows={(['startup', 'readiness', 'liveness'] as const).map(k => [
            k,
            c.probes[k] ?? 'not configured',
          ])}
        />
      </Section>
      {c.role !== 'init' && c.role !== 'ephemeral' && (
        <Section title="Resources" icon="mdi:speedometer">
          <Box display="flex" flexDirection="column" gap={GAP_SM}>
            <ResourceMeter label="CPU" r={c.cpu} format={formatCpu} />
            <ResourceMeter label="Memory" r={c.memory} format={formatMemory} />
          </Box>
        </Section>
      )}
      <Section title="Security context (effective)" icon="mdi:shield-outline">
        <KeyValues
          rows={[
            ['Privileged', c.security.privileged ? 'yes' : 'no'],
            ['runAsNonRoot', c.security.runAsNonRoot ? 'true' : 'not set'],
            [
              'runAsUser / Group',
              `${c.security.runAsUser ?? 'image default'} / ${
                c.security.runAsGroup ?? 'image default'
              }`,
            ],
            [
              'Privilege escalation',
              c.security.allowPrivilegeEscalation === false ? 'blocked' : 'allowed',
            ],
            ['Read-only root FS', c.security.readOnlyRootFilesystem ? 'yes' : 'no'],
            [
              'Capabilities',
              [
                ...(c.security.capabilities?.add ?? []).map(x => `+${x}`),
                ...(c.security.capabilities?.drop ?? []).map(x => `-${x}`),
              ].join(' ') || 'runtime default',
            ],
            ['Seccomp', c.security.seccompProfile?.type ?? 'not set'],
          ]}
        />
      </Section>
      <Section title={`Environment (${c.env.length}) · values hidden`} icon="mdi:variable">
        {c.env.length ? (
          <Box display="flex" flexWrap="wrap" gap={GAP_XS}>
            {c.env.map(e => (
              <Tooltip
                key={`${e.name}${e.ref}`}
                title={e.ref ? `${e.from}: ${e.ref}` : 'literal value (not shown)'}
              >
                <Chip
                  size="small"
                  variant="outlined"
                  icon={<Icon icon={ENV_ICON[e.from]} width={ICON_XS} />}
                  label={e.name}
                />
              </Tooltip>
            ))}
          </Box>
        ) : (
          <Typography variant="body2" color="text.secondary">
            None
          </Typography>
        )}
      </Section>
      <Section title="Command & hooks" icon="mdi:console">
        <KeyValues
          rows={[
            ['Command', c.command ? <Mono key="c">{c.command}</Mono> : 'image entrypoint'],
            ['Working dir', c.workingDir ?? 'image default'],
            ['postStart', props.life?.hooks.postStart ?? '—'],
            ['preStop', props.life?.hooks.preStop ?? '—'],
            ['Restart policy', props.life?.restartPolicy ?? '—'],
          ]}
        />
      </Section>
    </Box>
  );
}

function ContainerRow(props: {
  c: ContainerView;
  index: number;
  open: boolean;
  selected: boolean;
  onToggle: () => void;
  img?: ImageIntel;
  life?: Lifecycle;
  chain: PortChain;
  namespace: string;
}) {
  const { c } = props;
  const color = SEVERITY_COLOR[c.stateSeverity];
  return (
    <Paper
      variant="outlined"
      sx={{
        borderRadius: RADIUS,
        borderLeft: `${BAR}px solid ${color}`,
        bgcolor: props.selected ? alpha(kindStyle('Pod').color, SOFT) : undefined,
        overflow: 'hidden',
      }}
    >
      <Box
        display="flex"
        alignItems="center"
        gap={GAP_SM}
        px={GAP_MD}
        py={GAP_SM}
        onClick={props.onToggle}
        sx={{ cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' } }}
        role="button"
        aria-expanded={props.open}
      >
        <Icon icon={props.open ? 'mdi:chevron-down' : 'mdi:chevron-right'} width={ICON_SM} />
        {c.role === 'init' && (
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: WEIGHT_BOLD }}>
            {props.index + 1}.
          </Typography>
        )}
        <Tooltip title={ROLE_LABEL[c.role]}>
          <Box component="span" display="inline-flex" color="text.secondary">
            <Icon icon={ROLE_ICON[c.role]} width={ICON_SM} />
          </Box>
        </Tooltip>
        <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD, minWidth: 0 }} noWrap>
          {c.name}
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          noWrap
          sx={{ fontFamily: 'monospace', fontSize: FONT_XS, minWidth: 0, flex: 1 }}
        >
          {clip(c.image, IMAGE_CHARS)}
        </Typography>
        {c.ports.length > 0 && (
          <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
            {plural(c.ports.length, 'port')}
          </Typography>
        )}
        {c.restarts > 0 && (
          <Tooltip title={c.lastTermination ? `last: ${c.lastTermination}` : ''}>
            <Chip size="small" color="warning" variant="outlined" label={`↻ ${c.restarts}`} />
          </Tooltip>
        )}
        <SeverityChip severity={c.stateSeverity} label={c.state} />
      </Box>
      <Collapse in={props.open} unmountOnExit>
        <Box borderTop={1} borderColor="divider">
          <ContainerDetail
            c={c}
            img={props.img}
            life={props.life}
            chain={props.chain}
            namespace={props.namespace}
          />
        </Box>
      </Collapse>
    </Paper>
  );
}

export function ContainerExplorer(props: {
  view: PodView;
  images: Map<string, ImageIntel>;
  lifecycles: Map<string, Lifecycle>;
  chain: PortChain;
  selected?: string;
  onSelect: (name: string | undefined) => void;
}) {
  const { view } = props;
  const many = view.containers.length > COLLAPSE_AT;
  const [q, setQ] = useState('');
  const [roles, setRoles] = useState<ContainerRole[]>([]);
  const [problems, setProblems] = useState(false);
  const [open, setOpen] = useState<Set<string>>(() => {
    if (!many) return new Set(view.containers.map(c => c.name));
    return new Set(props.selected ? [props.selected] : []);
  });
  const counts = useMemo(
    () => Object.fromEntries(ROLES.map(r => [r, view.containers.filter(c => c.role === r).length])),
    [view]
  );
  const shown = view.containers.filter(
    c =>
      (!roles.length || roles.includes(c.role)) &&
      (!problems || isProblem(c)) &&
      q
        .trim()
        .toLowerCase()
        .split(' ')
        .filter(Boolean)
        .every(t => hay(c).includes(t))
  );
  const toggle = (name: string) => {
    const next = new Set(open);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOpen(next);
    props.onSelect(next.has(name) ? name : undefined);
  };
  const bad = view.containers.filter(isProblem).length;
  return (
    <Box display="flex" flexDirection="column" gap={GAP_MD}>
      <Box display="flex" gap={GAP_SM} flexWrap="wrap" alignItems="center">
        <TextField
          size="small"
          placeholder="Search name, image, port, state"
          value={q}
          onChange={e => setQ(e.target.value)}
          sx={{ minWidth: DETAIL_MIN }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon icon="mdi:magnify" width={ICON_SM} />
              </InputAdornment>
            ),
          }}
        />
        <ToggleButtonGroup
          size="small"
          value={roles}
          onChange={(_, v: ContainerRole[]) => setRoles(v)}
        >
          {ROLES.filter(r => counts[r]).map(r => (
            <ToggleButton key={r} value={r} sx={{ textTransform: 'none', gap: GAP_XS }}>
              <Icon icon={ROLE_ICON[r]} width={ICON_XS} />
              {ROLE_LABEL[r].split(' ')[0]} {counts[r]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        <FormControlLabel
          control={
            <Switch size="small" checked={problems} onChange={e => setProblems(e.target.checked)} />
          }
          label={<Typography variant="body2">Problems only ({bad})</Typography>}
        />
        <Box flex={1} />
        <Button size="small" onClick={() => setOpen(new Set(shown.map(c => c.name)))}>
          Expand all
        </Button>
        <Button size="small" onClick={() => setOpen(new Set())}>
          Collapse all
        </Button>
      </Box>
      <Typography variant="caption" color="text.secondary">
        {shown.length} of {plural(view.containers.length, 'container')} shown
        {many && ' · rows start collapsed for Pods with many containers'}
      </Typography>
      {ROLES.map(role => {
        const list = shown.filter(c => c.role === role);
        if (!list.length) return null;
        return (
          <Box key={role} display="flex" flexDirection="column" gap={GAP_XS}>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
            >
              {ROLE_GROUP[role]} ({list.length})
            </Typography>
            {list.map(c => (
              <ContainerRow
                key={c.name}
                c={c}
                index={view.containers.filter(x => x.role === 'init').indexOf(c)}
                open={open.has(c.name)}
                selected={props.selected === c.name}
                onToggle={() => toggle(c.name)}
                img={props.images.get(c.name)}
                life={props.lifecycles.get(c.name)}
                chain={props.chain}
                namespace={view.namespace}
              />
            ))}
          </Box>
        );
      })}
      {!shown.length && (
        <Typography variant="body2" color="text.secondary">
          No container matches the filters.
        </Typography>
      )}
    </Box>
  );
}

/** Compact tile for the architecture view of Pods with many containers. */
export function ContainerTile(props: { c: ContainerView; onOpen: () => void }) {
  const { c } = props;
  const sev: Severity = c.stateSeverity;
  return (
    <Tooltip title={`${ROLE_LABEL[c.role]} · ${c.image} · ${c.state}`}>
      <Paper
        variant="outlined"
        onClick={props.onOpen}
        sx={{
          px: GAP_SM,
          py: GAP_XS,
          borderRadius: RADIUS,
          borderLeft: `${BAR}px solid ${SEVERITY_COLOR[sev]}`,
          cursor: 'pointer',
          minWidth: 0,
          '&:hover': { bgcolor: 'action.hover' },
        }}
      >
        <Box display="flex" alignItems="center" gap={GAP_XS}>
          <Icon icon={ROLE_ICON[c.role]} width={ICON_XS} color={NEUTRAL} />
          <Typography variant="body2" noWrap sx={{ fontWeight: WEIGHT_BOLD, flex: 1, minWidth: 0 }}>
            {c.name}
          </Typography>
          {c.restarts > 0 && (
            <Typography variant="caption" color="warning.main">
              ↻{c.restarts}
            </Typography>
          )}
        </Box>
        <Typography variant="caption" color="text.secondary" noWrap component="div">
          {c.tag || 'digest'} · {c.ports.map(p => p.port).join(', ') || 'no ports'}
        </Typography>
      </Paper>
    </Tooltip>
  );
}

export { ObjLink };
