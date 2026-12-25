/**
 * The interactive Pod architecture diagram. Three lanes: configured incoming routing on the
 * left (routes → Service → Service port), the Pod in the middle (startup stages, init
 * containers, native sidecars, app and debug containers, volumes) and outgoing relationships on
 * the right (env-inferred targets, NetworkPolicy egress rules). Drawn connectors join a Service
 * port to the container port it resolves to, a container to the volumes it mounts and to the
 * targets it names. Hovering or clicking anything traces its connections.
 *
 * Every connector keeps its evidence (configuration, EndpointSlice state, an env value, a policy
 * rule): none of them is observed traffic. When the space is too narrow for lanes the diagram
 * stacks, and the port rows still name what reaches each container port.
 */
import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Chip,
  IconButton,
  InputAdornment,
  Paper,
  TextField,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { createContext, useContext, useMemo, useState } from 'react';
import { Severity } from '../model/findings';
import { Isolation, policyTypes } from '../model/netpol';
import { ContainerRole, ContainerView, PodView, VOLUME_LABEL } from '../model/podArch';
import {
  anchorOf,
  PodDiagram,
  relatedTo,
  ServiceEntry,
  ServicePortRow,
  Socket,
  stagesOf,
  TargetEntry,
  VolumeEntry,
} from '../model/podDiagram';
import { formatCpu, formatMemory } from '../model/quantity';
import { ROUTES } from '../resources';
import { ConnectorLayer, TONE_COLOR, useAnchor, Z_NODES } from './Connectors';
import { COLLAPSE_AT, isProblem } from './ContainerExplorer';
import {
  FONT_SM,
  FONT_XS,
  GAP_LG,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_MD,
  ICON_SM,
  ICON_XS,
  RADIUS,
  WEIGHT_BOLD,
} from './layout';
import { FLOW_COLOR, kindStyle, NEUTRAL, SEVERITY_COLOR } from './palette';
import { ResourceMeter } from './ResourceMeter';
import { LANES_MIN, useElementWidth } from './responsive';
import { KindIcon, Legend, ModuleLink, Mono, ObjLink, SeverityChip } from './ui';

// ---------------------------------------------------------------------------------------------
// Geometry and styling

const LANE_MIN = 180;
const LANE_MAX = 240;
/** Lanes take this share of the diagram width (clamped), the Pod lane takes the rest. */
const LANE_SHARE = 0.2;
const POD_MIN = 400;
/** Gap between lanes: the room the connectors curve through (px). */
const LANE_GAP = 48;
const STACK_ITEM_MIN = 220;
const CARD_MIN = 232;
const TILE_MIN = 170;
const BAR = 3;
const DOT = 10;
const HALF = 2;
const CARD_PAD = 8;
const NODE_BORDER = 1;
/** Socket dots sit centred on the card border, from a content row or from the card itself. */
const SOCKET_LEFT = -(CARD_PAD + BAR + DOT / HALF);
const SOCKET_RIGHT = -(CARD_PAD + NODE_BORDER + DOT / HALF);
const EDGE_OFFSET = -(NODE_BORDER + DOT / HALF);
const POD_BORDER = 2;
const LANE_BORDER = 3;
const SOFT = 0.05;
const MID = 0.35;
const STRONG = 0.55;
const DIM = 0.3;
const PIN_OUTLINE = 2;
const FADE = 'opacity 120ms ease';
const IMAGE_CHARS = 52;
const MOUNTS_SHOWN = 4;
const STATE_MAX = '45%';
const PROBLEMS_EXPANDED = 4;
/** Above this many volume mounts, mount lines show only for the traced item. */
const MOUNT_LINES_MAX = 14;

const clip = (s: string, n: number) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s);

const ROLE_ICON: Record<ContainerRole, string> = {
  init: 'mdi:numeric-1-box-outline',
  sidecar: 'mdi:motorbike',
  app: 'mdi:application-outline',
  ephemeral: 'mdi:bug-outline',
};
const GROUP_TITLE: Record<ContainerRole, string> = {
  init: 'Init containers',
  sidecar: 'Native sidecars',
  app: 'Application containers',
  ephemeral: 'Ephemeral debug containers',
};
const GROUP_HINT: Record<ContainerRole, string> = {
  init: 'run once, in order',
  sidecar: 'start first, run alongside',
  app: 'the workload',
  ephemeral: 'kubectl debug, never restarted',
};
/** Roles that run before the app: small groups of them share one row. */
const BEFORE_APP: ContainerRole[] = ['init', 'sidecar'];
const AFTER_APP: ContainerRole[] = ['app', 'ephemeral'];
const MESSAGE_LINES = 2;
/** GAP_SM in px: the gap of the card grids, needed to count their columns. */
const GRID_GAP = 8;
const EXPANDED_SPAN = 2;
const STAGE_LABEL: Record<ContainerRole, string> = {
  init: 'Init',
  sidecar: 'Sidecars',
  app: 'App',
  ephemeral: 'Debug',
};
const SEVERITIES: Severity[] = ['error', 'warning', 'info', 'ok'];

const VOLUME_KIND: Record<string, string> = {
  persistentVolumeClaim: 'PersistentVolumeClaim',
  ephemeral: 'PersistentVolumeClaim',
  configMap: 'ConfigMap',
  secret: 'Secret',
  hostPath: 'Node',
  projected: 'ServiceAccount',
  emptyDir: 'Volume',
};
const VOLUME_ICON_FALLBACK = 'mdi:folder-outline';
const ACCESS_COLOR: Record<VolumeEntry['access'], string> = {
  RW: FLOW_COLOR.mount,
  RO: NEUTRAL,
  mixed: FLOW_COLOR.mount,
  unmounted: SEVERITY_COLOR.warning,
};

// ---------------------------------------------------------------------------------------------
// Focus (hover traces, click pins)

interface Focus {
  anchors: Set<string> | null;
  pinned: string | null;
  hover: (key: string | null) => void;
  pin: (key: string) => void;
}

const FocusContext = createContext<Focus>({
  anchors: null,
  pinned: null,
  hover: () => undefined,
  pin: () => undefined,
});

function useFocusable(key: string) {
  const f = useContext(FocusContext);
  const lit = !!f.anchors?.has(key);
  return {
    dim: !!f.anchors && !lit,
    lit,
    pinned: f.pinned === key,
    handlers: {
      onMouseEnter: () => f.hover(key),
      onMouseLeave: () => f.hover(null),
      onClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        f.pin(key);
      },
    },
  };
}

const stop = (e: React.MouseEvent) => e.stopPropagation();

/** Socket dots only mean something where curves attach to them (the three-lane layout). */
const SocketsShown = createContext(true);

// ---------------------------------------------------------------------------------------------
// Building blocks

/** Connector socket on a card edge; registers the anchor the curves attach to. */
function SocketDot(props: {
  id: string;
  side: 'left' | 'right';
  color: string;
  /** Direct child of the card (not inside a padded content row). */
  edge?: boolean;
}) {
  const ref = useAnchor(props.id);
  const theme = useTheme();
  const shown = useContext(SocketsShown);
  const left = props.edge ? EDGE_OFFSET : SOCKET_LEFT;
  if (!shown) return null;
  const right = props.edge ? EDGE_OFFSET : SOCKET_RIGHT;
  return (
    <Box
      ref={ref}
      component="span"
      position="absolute"
      top="50%"
      left={props.side === 'left' ? left : undefined}
      right={props.side === 'right' ? right : undefined}
      width={DOT}
      height={DOT}
      borderRadius="50%"
      bgcolor={props.color}
      border={`${POD_BORDER}px solid ${theme.palette.background.paper}`}
      sx={{ transform: 'translateY(-50%)' }}
    />
  );
}

function NodeShell(props: {
  kind: string;
  title: React.ReactNode;
  /** Full title for the tooltip, when the title may be truncated. */
  titleText?: string;
  badge?: React.ReactNode;
  lines?: React.ReactNode[];
  children?: React.ReactNode;
  dashed?: boolean;
  anchor?: string;
  focusKey?: string;
  dot?: { side: 'left' | 'right'; color: string };
}) {
  // With a dot, the dot is the anchor (curves end at it), not the card.
  const ref = useAnchor(props.dot ? undefined : props.anchor);
  const key = props.focusKey ?? props.anchor ?? '';
  const f = useFocusable(key);
  const ks = kindStyle(props.kind);
  return (
    <Paper
      ref={ref}
      variant="outlined"
      {...(key ? f.handlers : {})}
      sx={{
        position: 'relative',
        zIndex: Z_NODES,
        p: `${CARD_PAD}px`,
        borderRadius: RADIUS,
        borderColor: alpha(ks.color, f.lit ? STRONG : MID),
        borderStyle: props.dashed ? 'dashed' : 'solid',
        outline: f.pinned ? `${PIN_OUTLINE}px solid ${ks.color}` : undefined,
        opacity: f.dim ? DIM : 1,
        transition: FADE,
        cursor: key ? 'pointer' : undefined,
        minWidth: 0,
      }}
    >
      {props.dot && props.anchor && <SocketDot id={props.anchor} edge {...props.dot} />}
      <Box display="flex" alignItems="center" gap={GAP_XS} minWidth={0}>
        <KindIcon kind={props.kind} />
        <Tooltip title={props.titleText ?? ''}>
          <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD, minWidth: 0 }} noWrap>
            {props.title}
          </Typography>
        </Tooltip>
        <Box flex={1} />
        {props.badge}
      </Box>
      {props.lines?.filter(Boolean).map((l, i) => (
        <Typography
          key={i}
          variant="caption"
          color="text.secondary"
          component="div"
          sx={{ overflowWrap: 'anywhere' }}
        >
          {l}
        </Typography>
      ))}
      {props.children}
    </Paper>
  );
}

function FlowArrow({ color, down }: { color: string; down?: boolean }) {
  return (
    <Box display="flex" justifyContent="center" color={color} py={down ? GAP_XS : 0}>
      <Icon icon={down ? 'mdi:arrow-down-bold' : 'mdi:arrow-down'} width={ICON_SM} />
    </Box>
  );
}

function Lane(props: {
  title: string;
  subtitle: string;
  color: string;
  stacked: boolean;
  children: React.ReactNode;
}) {
  return (
    <Box
      minWidth={0}
      p={GAP_MD}
      borderRadius={RADIUS}
      border={`1px solid ${alpha(props.color, MID)}`}
      borderTop={`${LANE_BORDER}px solid ${props.color}`}
      bgcolor={alpha(props.color, SOFT)}
    >
      <Box display="flex" alignItems="center" gap={GAP_XS} color={props.color}>
        <Icon icon="mdi:arrow-right-bold-circle-outline" width={ICON_MD} />
        <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }}>
          {props.title}
        </Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mb={GAP_SM}>
        {props.subtitle}
      </Typography>
      <Box
        display={props.stacked ? 'grid' : 'flex'}
        flexDirection="column"
        gridTemplateColumns={`repeat(auto-fill, minmax(${STACK_ITEM_MIN}px, 1fr))`}
        gap={GAP_SM}
        alignItems={props.stacked ? 'start' : undefined}
      >
        {props.children}
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Incoming lane

function PortRowView({ row }: { row: ServicePortRow }) {
  return (
    <Box position="relative" display="flex" alignItems="center" gap={GAP_XS} mt={GAP_XS}>
      <Typography variant="caption" sx={{ fontFamily: 'monospace', fontSize: FONT_XS }} noWrap>
        {row.text}
      </Typography>
      {row.hop.nodePort !== undefined && (
        <Tooltip title="NodePort: reachable on every node at this port">
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
            node {row.hop.nodePort}
          </Typography>
        </Tooltip>
      )}
      <Box flex={1} />
      <Tooltip title={row.state}>
        <Box component="span" display="inline-flex" color={TONE_COLOR[row.tone]}>
          <Icon icon={row.tone === 'ok' ? 'mdi:check-circle' : 'mdi:alert'} width={ICON_XS} />
        </Box>
      </Tooltip>
      <SocketDot id={row.anchor} side="right" color={TONE_COLOR[row.tone]} />
    </Box>
  );
}

function ServiceNode({ s, podNamespace }: { s: ServiceEntry; podNamespace: string }) {
  const svc = s.path.service;
  const type = svc.spec?.type ?? 'ClusterIP';
  const external = svc.status?.loadBalancer?.ingress?.map(i => i.ip ?? i.hostname) ?? [];
  const pending = type === 'LoadBalancer' && !external.length;
  return (
    <Box display="flex" flexDirection="column" gap={GAP_XS}>
      {s.path.routes.map((r, i) => (
        <React.Fragment key={`${r.via}-${r.viaName}-${r.host}-${r.path}-${i}`}>
          <NodeShell
            kind={r.via}
            titleText={`${r.via} ${r.viaNamespace ?? ''}/${r.viaName}`}
            focusKey={s.anchor}
            title={<ObjLink kind={r.via} namespace={r.viaNamespace} name={r.viaName} />}
            lines={[
              `${r.host}${r.path}${r.tls ? ' (TLS)' : ''}`,
              r.parents.length ? `via ${r.parents.join(', ')}` : '',
            ]}
            badge={
              r.accepted === false ? <SeverityChip severity="error" label="rejected" /> : undefined
            }
          />
          <FlowArrow color={FLOW_COLOR.incoming} />
        </React.Fragment>
      ))}
      <NodeShell
        kind="Service"
        titleText={`Service ${s.name}`}
        anchor={s.anchor}
        title={
          <ModuleLink
            route={ROUTES.services}
            query={{ ns: podNamespace, name: s.name }}
            title="Open in Service Topology"
          >
            {s.name}
          </ModuleLink>
        }
        badge={
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
            {type}
          </Typography>
        }
        lines={[
          svc.spec?.clusterIP === 'None' ? 'headless' : svc.spec?.clusterIP ?? '',
          external.length ? `external ${external.join(', ')}` : '',
          pending ? 'LoadBalancer address pending' : '',
        ]}
      >
        {!s.ports.length && (
          <Typography variant="caption" color="text.secondary">
            No ports
          </Typography>
        )}
        {s.ports.map(row => (
          <PortRowView key={row.anchor} row={row} />
        ))}
      </NodeShell>
    </Box>
  );
}

function IncomingLane(props: { view: PodView; diagram: PodDiagram; stacked: boolean }) {
  const { view, diagram } = props;
  const hostPorts = view.containers.flatMap(c => c.ports.filter(p => p.hostPort));
  const host = !!view.pod.spec.hostNetwork || hostPorts.length > 0;
  return (
    <Lane
      title="Incoming"
      subtitle="Configured routing to this Pod. Port state comes from EndpointSlices."
      color={FLOW_COLOR.incoming}
      stacked={props.stacked}
    >
      {!diagram.services.length && !host && (
        <Typography variant="body2" color="text.secondary">
          No Service selects this Pod: it is reachable only by its IP{' '}
          {view.ips[0] ? <Mono>{view.ips[0]}</Mono> : ''}.
        </Typography>
      )}
      {diagram.services.map(s => (
        <ServiceNode key={s.name} s={s} podNamespace={view.namespace} />
      ))}
      {host && (
        <NodeShell
          kind="Node"
          titleText={view.node}
          anchor={anchorOf.host}
          dot={{ side: 'right', color: FLOW_COLOR.incoming }}
          title={view.node ?? 'node'}
          badge={<SeverityChip severity="warning" label="host" />}
          lines={[
            view.pod.spec.hostNetwork
              ? 'hostNetwork: every container port is a node port'
              : `hostPort ${hostPorts.map(p => `${p.hostPort}→${p.port}`).join(', ')}`,
          ]}
        />
      )}
    </Lane>
  );
}

// ---------------------------------------------------------------------------------------------
// Outgoing lane

const EVIDENCE_TEXT: Record<string, string> = {
  configured: 'configured',
  observed: 'observed',
  inferred: 'inferred from env',
  policy: 'policy egress rule',
};

function TargetNode({ t, podNamespace }: { t: TargetEntry; podNamespace: string }) {
  const o = t.target;
  const policy = o.evidence === 'policy';
  const title =
    o.kind === 'Service' ? (
      <ModuleLink route={ROUTES.services} query={{ ns: o.namespace, name: o.name }}>
        {o.name}
        {o.namespace && o.namespace !== podNamespace ? `.${o.namespace}` : ''}
      </ModuleLink>
    ) : (
      o.name
    );
  return (
    <NodeShell
      kind={policy ? 'NetworkPolicy' : o.kind}
      titleText={o.name}
      anchor={t.anchor}
      dashed={!policy}
      dot={{ side: 'left', color: policy ? FLOW_COLOR.policy : FLOW_COLOR.outgoing }}
      title={title}
      lines={[
        <Box
          key="evidence"
          component="span"
          color={policy ? FLOW_COLOR.policy : FLOW_COLOR.outgoing}
          fontWeight={WEIGHT_BOLD}
        >
          {EVIDENCE_TEXT[o.evidence]}
          {o.port ? ` · port ${o.port}` : ''}
        </Box>,
        o.detail,
      ]}
    />
  );
}

function OutgoingLane(props: {
  view: PodView;
  diagram: PodDiagram;
  isolation: Isolation;
  stacked: boolean;
}) {
  const { isolation } = props;
  const egressBy = isolation.policies
    .filter(p => policyTypes(p).includes('egress'))
    .map(p => p.metadata.name);
  const inferred = props.diagram.targets.filter(t => t.target.evidence !== 'policy');
  return (
    <Lane
      title="Outgoing"
      subtitle="Connections the Pod may open: names found in env values and NetworkPolicy egress rules. Not observed traffic."
      color={FLOW_COLOR.outgoing}
      stacked={props.stacked}
    >
      <NodeShell
        kind="NetworkPolicy"
        titleText={isolation.egress ? 'Egress restricted' : 'Egress not restricted'}
        title={isolation.egress ? 'Egress restricted' : 'Egress not restricted'}
        badge={
          <Box
            component="span"
            display="inline-flex"
            color={SEVERITY_COLOR[isolation.egress ? 'ok' : 'info']}
          >
            <Icon
              icon={isolation.egress ? 'mdi:shield-check' : 'mdi:shield-off-outline'}
              width={ICON_SM}
            />
          </Box>
        }
        lines={[
          isolation.egress
            ? `By ${egressBy.join(', ')}`
            : 'No NetworkPolicy selects this Pod for egress: it may connect anywhere',
        ]}
      />
      {!inferred.length && (
        <Typography variant="body2" color="text.secondary">
          No Service or external host found in environment variables.
        </Typography>
      )}
      {props.diagram.targets.map(t => (
        <TargetNode key={t.anchor} t={t} podNamespace={props.view.namespace} />
      ))}
    </Lane>
  );
}

// ---------------------------------------------------------------------------------------------
// Containers

const SOCKET_COLOR = (s: Socket) => {
  if (s.from.some(f => f.tone === 'error')) return SEVERITY_COLOR.error;
  if (s.from.some(f => f.tone === 'warning')) return SEVERITY_COLOR.warning;
  if (s.from.length || s.hostPort) return FLOW_COLOR.incoming;
  return NEUTRAL;
};

function SocketRow({ s, hostNetwork }: { s: Socket; hostNetwork: boolean }) {
  const exposed = s.from.length > 0 || !!s.hostPort || hostNetwork;
  return (
    <Box position="relative" display="flex" alignItems="center" gap={GAP_XS} flexWrap="wrap">
      {exposed && <SocketDot id={s.anchor} side="left" color={SOCKET_COLOR(s)} />}
      <Typography
        variant="caption"
        sx={{ fontFamily: 'monospace', fontWeight: WEIGHT_BOLD, fontSize: FONT_XS }}
      >
        {s.port}/{s.protocol}
      </Typography>
      {s.name && (
        <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
          {s.name}
        </Typography>
      )}
      <Box flex={1} />
      {s.from.map(f => (
        <Typography
          key={`${f.service}:${f.port}`}
          variant="caption"
          sx={{ fontSize: FONT_XS, color: TONE_COLOR[f.tone], whiteSpace: 'nowrap' }}
        >
          ← {f.service}:{f.port}
        </Typography>
      ))}
      {(s.hostPort || hostNetwork) && (
        <Typography
          variant="caption"
          sx={{ fontSize: FONT_XS, color: SEVERITY_COLOR.warning, whiteSpace: 'nowrap' }}
        >
          ← node :{s.hostPort ?? s.port}
        </Typography>
      )}
      {!exposed && (
        <Tooltip title="Declared, but no Service targets it and it has no hostPort">
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
            not exposed
          </Typography>
        </Tooltip>
      )}
    </Box>
  );
}

function CardSection(props: { icon: string; title: string; children: React.ReactNode }) {
  return (
    <Box mt={GAP_SM} minWidth={0}>
      <Box display="flex" alignItems="center" gap={GAP_XS} color="text.secondary">
        <Icon icon={props.icon} width={ICON_XS} />
        <Typography
          variant="caption"
          sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase', fontSize: FONT_XS }}
        >
          {props.title}
        </Typography>
      </Box>
      <Box display="flex" flexDirection="column" gap={GAP_XS} mt={GAP_XS}>
        {props.children}
      </Box>
    </Box>
  );
}

const PROBES: Array<{ key: 'startup' | 'liveness' | 'readiness'; letter: string }> = [
  { key: 'startup', letter: 'S' },
  { key: 'liveness', letter: 'L' },
  { key: 'readiness', letter: 'R' },
];

function ContainerDetails(props: CardProps) {
  const { c, sockets, hostNetwork } = props;
  const runs = c.role !== 'init' && c.role !== 'ephemeral';
  const mounts = mountsOf(props);
  return (
    <>
      <Tooltip title={`${c.image}${c.digest ? ` @${c.digest}` : ''}`}>
        <Typography
          variant="caption"
          color="text.secondary"
          component="div"
          sx={{ fontFamily: 'monospace', fontSize: FONT_XS }}
          noWrap
        >
          {clip(c.image, IMAGE_CHARS)}
        </Typography>
      </Tooltip>
      {c.lastTermination && (
        <Typography variant="caption" color="text.secondary" component="div">
          Last exit: {c.lastTermination}
        </Typography>
      )}
      {c.waiting?.message && (
        <Tooltip title={c.waiting.message}>
          <Typography
            variant="caption"
            component="div"
            sx={{
              color: SEVERITY_COLOR[c.stateSeverity],
              overflowWrap: 'anywhere',
              display: '-webkit-box',
              WebkitLineClamp: MESSAGE_LINES,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {c.waiting.message}
          </Typography>
        </Tooltip>
      )}
      {c.target && (
        <Typography variant="caption" color="text.secondary" component="div">
          Joins the namespaces of {c.target}
        </Typography>
      )}
      {sockets.length > 0 && (
        <CardSection icon="mdi:ethernet" title="Ports">
          {sockets.map(s => (
            <SocketRow key={s.anchor} s={s} hostNetwork={hostNetwork} />
          ))}
        </CardSection>
      )}
      {runs && (
        <CardSection icon="mdi:speedometer" title="Resources">
          <ResourceMeter label="CPU" r={c.cpu} format={formatCpu} />
          <ResourceMeter label="Memory" r={c.memory} format={formatMemory} />
        </CardSection>
      )}
      {mounts.length > 0 && (
        <CardSection icon="mdi:database-outline" title={`Mounts (${mounts.length})`}>
          {mounts.slice(0, MOUNTS_SHOWN).map(m => (
            <Box key={`${m.volume}:${m.path}`} display="flex" gap={GAP_XS} minWidth={0}>
              <Typography
                variant="caption"
                sx={{ fontFamily: 'monospace', fontSize: FONT_XS, minWidth: 0 }}
                noWrap
              >
                {m.path}
              </Typography>
              <Box flex={1} />
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontSize: FONT_XS, whiteSpace: 'nowrap' }}
              >
                {m.volume} · {m.readOnly ? 'RO' : 'RW'}
              </Typography>
            </Box>
          ))}
          {mounts.length > MOUNTS_SHOWN && (
            <Typography variant="caption" color="text.secondary">
              +{mounts.length - MOUNTS_SHOWN} more (Volumes tab)
            </Typography>
          )}
        </CardSection>
      )}
      {runs && (
        <Box display="flex" gap={GAP_XS} mt={GAP_SM} alignItems="center">
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: FONT_XS }}>
            Probes
          </Typography>
          {PROBES.map(p => (
            <Tooltip key={p.key} title={`${p.key}: ${c.probes[p.key] ?? 'not configured'}`}>
              <Box
                component="span"
                px={GAP_XS}
                borderRadius={RADIUS}
                fontSize={FONT_XS}
                fontWeight={WEIGHT_BOLD}
                border={`1px solid ${c.probes[p.key] ? SEVERITY_COLOR.ok : NEUTRAL}`}
                color={c.probes[p.key] ? SEVERITY_COLOR.ok : 'text.disabled'}
              >
                {p.letter}
              </Box>
            </Tooltip>
          ))}
        </Box>
      )}
    </>
  );
}

function ContainerSummary(props: CardProps) {
  const { c, sockets } = props;
  const mounts = mountsOf(props);
  return (
    <Box display="flex" alignItems="center" gap={GAP_XS} flexWrap="wrap" mt={GAP_XS} minWidth={0}>
      <Typography
        variant="caption"
        sx={{
          fontSize: FONT_XS,
          fontWeight: WEIGHT_BOLD,
          color: SEVERITY_COLOR[c.stateSeverity],
          minWidth: 0,
          maxWidth: '100%',
        }}
        noWrap
      >
        {c.state}
      </Typography>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ fontFamily: 'monospace', fontSize: FONT_XS }}
        noWrap
      >
        {c.tag || 'digest'}
      </Typography>
      {sockets.map(s => (
        <Box
          key={s.anchor}
          component="span"
          px={GAP_XS}
          borderRadius={RADIUS}
          fontSize={FONT_XS}
          border={`1px solid ${SOCKET_COLOR(s)}`}
          color={SOCKET_COLOR(s)}
        >
          {s.port}
        </Box>
      ))}
      {mounts.length > 0 && (
        <Tooltip title={mounts.map(m => `${m.path} ← ${m.volume}`).join(' · ')}>
          <Box display="inline-flex" alignItems="center" color="text.secondary">
            <Icon icon="mdi:database-outline" width={ICON_XS} />
            <Typography variant="caption" sx={{ fontSize: FONT_XS }}>
              {mounts.length}
            </Typography>
          </Box>
        </Tooltip>
      )}
    </Box>
  );
}

interface CardProps {
  c: ContainerView;
  sockets: Socket[];
  hostNetwork: boolean;
  /** Mounts of these volumes are left out (the hidden service-account token volume). */
  hiddenVolumes: Set<string>;
}

const mountsOf = (p: CardProps) => p.c.mounts.filter(m => !p.hiddenVolumes.has(m.volume));

function ContainerNode(
  props: CardProps & {
    index?: number;
    expanded: boolean;
    onToggle: () => void;
    onOpen?: () => void;
  }
) {
  const { c } = props;
  const key = anchorOf.container(c.name);
  const ref = useAnchor(key);
  const f = useFocusable(key);
  const theme = useTheme();
  const color = SEVERITY_COLOR[c.stateSeverity];
  const pod = kindStyle('Pod').color;
  return (
    <Paper
      ref={ref}
      variant="outlined"
      {...f.handlers}
      sx={{
        position: 'relative',
        zIndex: Z_NODES,
        p: `${CARD_PAD}px`,
        borderRadius: RADIUS,
        borderLeft: `${BAR}px solid ${color}`,
        borderColor: f.lit ? alpha(pod, STRONG) : undefined,
        borderLeftColor: color,
        outline: f.pinned ? `${PIN_OUTLINE}px solid ${pod}` : undefined,
        bgcolor: theme.palette.background.paper,
        opacity: f.dim ? DIM : 1,
        transition: FADE,
        cursor: 'pointer',
        minWidth: 0,
      }}
    >
      {!props.expanded && props.sockets.length > 0 && (
        <SocketAnchors sockets={props.sockets} hostNetwork={props.hostNetwork} />
      )}
      <Box display="flex" alignItems="center" gap={GAP_XS} minWidth={0}>
        {props.index !== undefined && (
          <Box
            component="span"
            fontSize={FONT_XS}
            fontWeight={WEIGHT_BOLD}
            color="text.secondary"
            sx={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {props.index}.
          </Box>
        )}
        <Icon icon={ROLE_ICON[c.role]} width={ICON_XS} color={NEUTRAL} />
        <Tooltip title={c.name}>
          <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD, minWidth: 0, flex: 1 }} noWrap>
            {c.name}
          </Typography>
        </Tooltip>
        <Tooltip title={c.waiting?.message ?? c.state}>
          {props.expanded ? (
            <Box
              component="span"
              fontSize={FONT_XS}
              fontWeight={WEIGHT_BOLD}
              color={color}
              maxWidth={STATE_MAX}
              sx={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {c.state}
            </Box>
          ) : (
            <Box
              component="span"
              width={DOT - HALF}
              height={DOT - HALF}
              borderRadius="50%"
              bgcolor={color}
              flexShrink={0}
            />
          )}
        </Tooltip>
        {c.restarts > 0 && (
          <Tooltip title={`${c.restarts} restart(s)`}>
            <Box
              component="span"
              fontSize={FONT_XS}
              fontWeight={WEIGHT_BOLD}
              color={SEVERITY_COLOR.warning}
            >
              ↻{c.restarts}
            </Box>
          </Tooltip>
        )}
        <Tooltip title={props.expanded ? 'Collapse' : 'Expand'}>
          <IconButton
            size="small"
            onClick={e => {
              stop(e);
              props.onToggle();
            }}
            sx={{ p: 0 }}
            aria-label={props.expanded ? `Collapse ${c.name}` : `Expand ${c.name}`}
          >
            <Icon icon={props.expanded ? 'mdi:chevron-up' : 'mdi:chevron-down'} width={ICON_SM} />
          </IconButton>
        </Tooltip>
        {props.onOpen && (
          <Tooltip title="Open container details">
            <IconButton
              size="small"
              onClick={e => {
                stop(e);
                props.onOpen?.();
              }}
              sx={{ p: 0 }}
              aria-label={`Open ${c.name} details`}
            >
              <Icon icon="mdi:open-in-app" width={ICON_SM} />
            </IconButton>
          </Tooltip>
        )}
      </Box>
      {props.expanded ? <ContainerDetails {...props} /> : <ContainerSummary {...props} />}
    </Paper>
  );
}

/**
 * A collapsed card has no port rows, so its sockets stack on the left border (one dot per
 * exposed port): incoming curves still end at a port, not at the card.
 */
function SocketAnchors({ sockets, hostNetwork }: { sockets: Socket[]; hostNetwork: boolean }) {
  const exposed = sockets.filter(s => s.from.length || s.hostPort || hostNetwork);
  return (
    <Box
      position="absolute"
      top={0}
      bottom={0}
      left={0}
      display="flex"
      flexDirection="column"
      justifyContent="center"
      gap={GAP_XS}
    >
      {exposed.map(s => (
        <Box key={s.anchor} position="relative" height={DOT} width={0} ml={`${CARD_PAD}px`}>
          <SocketDot id={s.anchor} side="left" color={SOCKET_COLOR(s)} />
        </Box>
      ))}
    </Box>
  );
}

function statusDots(list: ContainerView[]) {
  return SEVERITIES.map(sev => ({ sev, n: list.filter(c => c.stateSeverity === sev).length }))
    .filter(x => x.n > 0)
    .map(x => (
      <Box
        key={x.sev}
        component="span"
        display="inline-flex"
        alignItems="center"
        gap={GAP_XS}
        fontSize={FONT_XS}
        color="text.secondary"
      >
        <Box
          width={DOT - HALF}
          height={DOT - HALF}
          borderRadius="50%"
          bgcolor={SEVERITY_COLOR[x.sev]}
        />
        {x.n}
      </Box>
    ));
}

interface GroupItem {
  key: string;
  expanded: boolean;
  node: React.ReactNode;
}

/** Column minimum of a group: wide cards when all are open, compact tiles otherwise. */
const columnMin = (items: GroupItem[]) => (items.every(i => i.expanded) ? CARD_MIN : TILE_MIN);

function GroupSection(props: {
  role: ContainerRole;
  all: ContainerView[];
  shown: ContainerView[];
  collapsed: boolean;
  onToggle: () => void;
  items: GroupItem[];
}) {
  const ref = useAnchor(anchorOf.group(props.role));
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const filtered = props.shown.length !== props.all.length;
  const min = columnMin(props.items);
  const columns = Math.max(1, Math.floor((width + GRID_GAP) / (min + GRID_GAP)));
  // In a group of compact tiles an open card spans two columns, when there are two.
  const span = min === TILE_MIN && columns >= EXPANDED_SPAN ? EXPANDED_SPAN : 1;
  return (
    <Box>
      <Box
        ref={ref}
        display="flex"
        alignItems="center"
        gap={GAP_XS}
        flexWrap="wrap"
        onClick={props.onToggle}
        sx={{ cursor: 'pointer', userSelect: 'none' }}
        color="text.secondary"
      >
        <Icon icon={props.collapsed ? 'mdi:chevron-right' : 'mdi:chevron-down'} width={ICON_SM} />
        <Icon icon={ROLE_ICON[props.role]} width={ICON_XS} />
        <Typography
          variant="caption"
          sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
          color="text.primary"
        >
          {GROUP_TITLE[props.role]} ({filtered ? `${props.shown.length} of ` : ''}
          {props.all.length})
        </Typography>
        <Typography variant="caption" sx={{ fontSize: FONT_XS }}>
          · {GROUP_HINT[props.role]}
        </Typography>
        <Box flex={1} />
        <Box display="flex" gap={GAP_SM}>
          {statusDots(props.all)}
        </Box>
      </Box>
      {!props.collapsed && props.shown.length > 0 && (
        <Box
          ref={measure}
          display="grid"
          gap={`${GRID_GAP}px`}
          mt={GAP_XS}
          pl={`${CARD_PAD}px`}
          alignItems="start"
          gridAutoFlow="row dense"
          gridTemplateColumns={`repeat(auto-fill, minmax(${min}px, 1fr))`}
        >
          {props.items.map(i => (
            <Box key={i.key} minWidth={0} gridColumn={i.expanded ? `span ${span}` : undefined}>
              {i.node}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

function StageStrip(props: { containers: ContainerView[]; onStage: (r: ContainerRole) => void }) {
  const stages = stagesOf(props.containers);
  if (stages.length < HALF) return null;
  return (
    <Box display="flex" alignItems="center" gap={GAP_XS} flexWrap="wrap" mb={GAP_MD}>
      <Typography variant="caption" color="text.secondary" sx={{ mr: GAP_XS }}>
        Startup
      </Typography>
      {stages.map((s, i) => {
        const worst = SEVERITIES.find(sev => s.counts[sev] > 0) ?? 'ok';
        return (
          <React.Fragment key={s.role}>
            {i > 0 && (
              <Box component="span" color="text.secondary" display="inline-flex">
                <Icon
                  icon={s.role === 'ephemeral' ? 'mdi:plus' : 'mdi:arrow-right'}
                  width={ICON_XS}
                />
              </Box>
            )}
            <Chip
              size="small"
              variant="outlined"
              onClick={() => props.onStage(s.role)}
              icon={<Icon icon={ROLE_ICON[s.role]} width={ICON_XS} />}
              label={`${STAGE_LABEL[s.role]} ${s.counts.ok}/${s.total}${
                s.restarts ? ` · ↻${s.restarts}` : ''
              }`}
              sx={{ borderColor: SEVERITY_COLOR[worst], fontSize: FONT_XS }}
            />
          </React.Fragment>
        );
      })}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Volumes

function VolumeChip({ v }: { v: VolumeEntry }) {
  const ref = useAnchor(v.anchor);
  const f = useFocusable(v.anchor);
  const theme = useTheme();
  const kind = VOLUME_KIND[v.row.type];
  const icon = kind ? kindStyle(kind).icon : VOLUME_ICON_FALLBACK;
  const missing = v.row.source.missing;
  const title = v.row.mounts.length
    ? v.row.mounts
        .map(
          m => `${m.container}: ${m.path} (${m.access}${m.subPath ? `, subPath ${m.subPath}` : ''})`
        )
        .join(' · ')
    : 'Not mounted by any container';
  return (
    <Tooltip title={title}>
      <Box
        ref={ref}
        {...f.handlers}
        position="relative"
        zIndex={Z_NODES}
        display="inline-flex"
        flexDirection="column"
        px={GAP_SM}
        py={GAP_XS}
        borderRadius={RADIUS}
        border={`1px ${v.access === 'unmounted' ? 'dashed' : 'solid'} ${
          missing ? SEVERITY_COLOR.error : alpha(FLOW_COLOR.mount, f.lit ? 1 : STRONG)
        }`}
        bgcolor={theme.palette.background.paper}
        maxWidth="100%"
        minWidth={0}
        sx={{
          cursor: 'pointer',
          opacity: f.dim ? DIM : 1,
          transition: FADE,
          outline: f.pinned ? `${PIN_OUTLINE}px solid ${FLOW_COLOR.mount}` : undefined,
        }}
      >
        <Box display="flex" alignItems="center" gap={GAP_XS} minWidth={0}>
          <Box display="inline-flex" color={FLOW_COLOR.mount}>
            <Icon icon={icon} width={ICON_XS} />
          </Box>
          <Typography variant="caption" sx={{ fontWeight: WEIGHT_BOLD }} noWrap>
            {v.row.name}
          </Typography>
          <Box
            component="span"
            fontSize={FONT_XS}
            fontWeight={WEIGHT_BOLD}
            color={ACCESS_COLOR[v.access]}
          >
            {v.access}
          </Box>
          {v.shared && (
            <Tooltip title={`Shared by ${v.containers.join(', ')}`}>
              <Box component="span" display="inline-flex" color={FLOW_COLOR.mount}>
                <Icon icon="mdi:share-variant" width={ICON_XS} />
              </Box>
            </Tooltip>
          )}
          {missing && <SeverityChip severity="error" label="missing" />}
        </Box>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontSize: FONT_XS, minWidth: 0 }}
          noWrap
        >
          {VOLUME_LABEL[v.row.type]}
          {v.row.source.refName ? ` ${v.row.source.refName}` : ''}
          {v.row.system ? ' · service-account token' : ''}
        </Typography>
      </Box>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------------------------
// The diagram

function Toggle(props: {
  on: boolean;
  label: string;
  icon: string;
  onClick: () => void;
  title: string;
}) {
  return (
    <Tooltip title={props.title}>
      <Chip
        size="small"
        variant={props.on ? 'filled' : 'outlined'}
        color={props.on ? 'primary' : 'default'}
        icon={<Icon icon={props.icon} width={ICON_XS} />}
        label={props.label}
        onClick={props.onClick}
      />
    </Tooltip>
  );
}

const LEGEND = [
  { color: FLOW_COLOR.incoming, label: 'Incoming: Service port → container port, ready endpoint' },
  {
    color: SEVERITY_COLOR.warning,
    label: 'Endpoint not ready, or port not declared',
    dashed: true,
  },
  {
    color: SEVERITY_COLOR.error,
    label: 'Broken: port name or endpoint port missing',
    dashed: true,
  },
  { color: FLOW_COLOR.outgoing, label: 'Outgoing: inferred from env', dashed: true },
  { color: FLOW_COLOR.policy, label: 'Egress allowed by NetworkPolicy', dashed: true },
  { color: FLOW_COLOR.mount, label: 'Volume mount (dashed: read-only)' },
];

function matchesContainer(c: ContainerView, q: string): boolean {
  const hay = `${c.name} ${c.image} ${c.state} ${c.ports.map(p => p.port).join(' ')}`.toLowerCase();
  return hay.includes(q);
}

export function PodArchitecture(props: {
  view: PodView;
  diagram: PodDiagram;
  isolation: Isolation;
  onOpenContainer?: (name: string) => void;
}) {
  const { view, diagram } = props;
  const [measure, width] = useElementWidth<HTMLDivElement>();
  const lanes = width >= LANES_MIN;
  const lane = Math.round(Math.min(LANE_MAX, Math.max(LANE_MIN, width * LANE_SHARE)));
  const many = view.containers.length > COLLAPSE_AT;
  const [expanded, setExpanded] = useState<Set<string>>(
    () =>
      new Set(
        many
          ? view.containers
              .filter(isProblem)
              .slice(0, PROBLEMS_EXPANDED)
              .map(c => c.name)
          : view.containers.map(c => c.name)
      )
  );
  const [collapsed, setCollapsed] = useState<Set<ContainerRole>>(new Set());
  const [q, setQ] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [showSystem, setShowSystem] = useState(false);
  const userMounts = diagram.connectors.filter(c => c.kind === 'mount' && !c.system).length;
  const [allMounts, setAllMounts] = useState(userMounts <= MOUNT_LINES_MAX);

  const focus = hover ?? pinned;
  const related = useMemo(() => relatedTo(diagram.connectors, focus), [diagram, focus]);
  const visible = useMemo(
    () =>
      diagram.connectors
        .filter(c => lanes || c.kind === 'mount')
        .filter(c => showSystem || !c.system)
        .filter(c => c.kind !== 'mount' || allMounts || related?.connectors.has(c.id)),
    [diagram, lanes, showSystem, allMounts, related]
  );
  const focusValue = useMemo<Focus>(
    () => ({
      anchors: related?.anchors ?? null,
      pinned,
      hover: setHover,
      pin: key => setPinned(p => (p === key ? null : key)),
    }),
    [related, pinned]
  );

  const term = q.trim().toLowerCase();
  const toggle = <T,>(set: Set<T>, v: T) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  };
  const volumes = diagram.volumes.filter(v => showSystem || !v.row.system);
  const hiddenVolumes = useMemo(
    () => new Set(showSystem ? [] : diagram.volumes.filter(v => v.row.system).map(v => v.row.name)),
    [diagram, showSystem]
  );
  const systemCount = diagram.volumes.length - diagram.volumes.filter(v => !v.row.system).length;
  const hostNetwork = !!view.pod.spec.hostNetwork;
  const readyRunning = view.containers.filter(c => c.role === 'app' || c.role === 'sidecar');
  const podColor = kindStyle('Pod').color;

  const group = (role: ContainerRole) => {
    const all = view.containers.filter(c => c.role === role);
    if (!all.length) return null;
    const shown = term ? all.filter(c => matchesContainer(c, term)) : all;
    const items: GroupItem[] = shown.map(c => ({
      key: c.name,
      expanded: expanded.has(c.name),
      node: (
        <ContainerNode
          c={c}
          index={role === 'init' ? all.indexOf(c) + 1 : undefined}
          sockets={diagram.sockets.get(c.name) ?? []}
          hostNetwork={hostNetwork}
          hiddenVolumes={hiddenVolumes}
          expanded={expanded.has(c.name)}
          onToggle={() => setExpanded(s => toggle(s, c.name))}
          onOpen={props.onOpenContainer ? () => props.onOpenContainer?.(c.name) : undefined}
        />
      ),
    }));
    // Grow with the number of cards, so small groups share a row and big ones get their own.
    const cards = Math.max(shown.length, 1);
    return (
      <Box key={role} flex={`${cards} 1 ${cards * columnMin(items)}px`} minWidth={0}>
        <GroupSection
          role={role}
          all={all}
          shown={shown}
          collapsed={collapsed.has(role)}
          onToggle={() => setCollapsed(s => toggle(s, role))}
          items={items}
        />
      </Box>
    );
  };

  const pod = (
    <PodBox color={podColor}>
      <Box
        display="flex"
        alignItems="center"
        gap={GAP_SM}
        flexWrap="wrap"
        mb={GAP_SM}
        onMouseEnter={() => setHover(anchorOf.pod)}
        onMouseLeave={() => setHover(null)}
      >
        <KindIcon kind="Pod" size={ICON_MD} />
        <Typography variant="subtitle1" sx={{ fontWeight: WEIGHT_BOLD, overflowWrap: 'anywhere' }}>
          {view.name}
        </Typography>
        <SeverityChip severity={view.health} label={view.phase} />
        <Typography variant="caption" color="text.secondary">
          {view.ips.join(', ') || 'no IP'} · {view.node ?? 'unscheduled'}
          {view.qos ? ` · ${view.qos}` : ''} · {readyRunning.filter(c => c.ready).length}/
          {readyRunning.length} ready
          {view.restarts ? ` · ↻${view.restarts}` : ''}
        </Typography>
      </Box>
      <StageStrip containers={view.containers} onStage={r => setCollapsed(s => toggle(s, r))} />
      <Box display="flex" flexDirection="column" gap={GAP_MD}>
        {[BEFORE_APP, AFTER_APP].map(roles => (
          <Box
            key={roles.join()}
            display="flex"
            flexWrap="wrap"
            columnGap={GAP_LG}
            rowGap={GAP_MD}
            minWidth={0}
          >
            {roles.map(role => group(role))}
          </Box>
        ))}
        <Box>
          <Box display="flex" alignItems="center" gap={GAP_XS} color="text.secondary" mb={GAP_SM}>
            <Icon icon="mdi:database-outline" width={ICON_XS} />
            <Typography
              variant="caption"
              sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
              color="text.primary"
            >
              Volumes ({volumes.length})
            </Typography>
            {systemCount > 0 && !showSystem && (
              <Typography variant="caption" sx={{ fontSize: FONT_XS }}>
                · {systemCount} service-account token volume hidden
              </Typography>
            )}
          </Box>
          <Box display="flex" gap={GAP_SM} flexWrap="wrap" pl={`${CARD_PAD}px`}>
            {!volumes.length && (
              <Typography variant="body2" color="text.secondary">
                None
              </Typography>
            )}
            {volumes.map(v => (
              <VolumeChip key={v.anchor} v={v} />
            ))}
          </Box>
        </Box>
      </Box>
    </PodBox>
  );

  return (
    <Paper variant="outlined" sx={{ borderRadius: RADIUS, p: GAP_LG, minWidth: 0 }}>
      <Box display="flex" alignItems="center" gap={GAP_SM} flexWrap="wrap" mb={GAP_XS}>
        <Box display="inline-flex" color="text.secondary">
          <Icon icon="mdi:sitemap-outline" width={ICON_MD} />
        </Box>
        <Typography variant="subtitle1" sx={{ fontWeight: WEIGHT_BOLD }}>
          Pod architecture
        </Typography>
        <Box flex={1} />
        {many && (
          <TextField
            size="small"
            placeholder={`Filter ${view.containers.length} containers`}
            value={q}
            onChange={e => setQ(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <Icon icon="mdi:magnify" width={ICON_SM} />
                </InputAdornment>
              ),
            }}
            sx={{ width: STACK_ITEM_MIN }}
          />
        )}
        <Chip
          size="small"
          variant="outlined"
          icon={<Icon icon="mdi:unfold-more-horizontal" width={ICON_XS} />}
          label="Expand all"
          onClick={() => setExpanded(new Set(view.containers.map(c => c.name)))}
        />
        <Chip
          size="small"
          variant="outlined"
          icon={<Icon icon="mdi:unfold-less-horizontal" width={ICON_XS} />}
          label="Collapse all"
          onClick={() => setExpanded(new Set())}
        />
        <Toggle
          on={allMounts}
          icon="mdi:vector-polyline"
          label="Mount lines"
          title={
            allMounts
              ? 'Showing every mount line. Click to show them only for the traced item.'
              : 'Mount lines show for the traced item only. Click to show all.'
          }
          onClick={() => setAllMounts(v => !v)}
        />
        {systemCount > 0 && (
          <Toggle
            on={showSystem}
            icon="mdi:account-key-outline"
            label="System volumes"
            title="The projected service-account token volume Kubernetes adds to every container"
            onClick={() => setShowSystem(v => !v)}
          />
        )}
        {pinned && (
          <Chip
            size="small"
            color="primary"
            label="Clear trace"
            onDelete={() => setPinned(null)}
            onClick={() => setPinned(null)}
          />
        )}
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mb={GAP_MD}>
        Hover or click any item to trace its connections. Lines show configuration and EndpointSlice
        state, not observed traffic.
      </Typography>
      <Box ref={measure} minWidth={0}>
        <SocketsShown.Provider value={lanes}>
          <FocusContext.Provider value={focusValue}>
            <ConnectorLayer
              connectors={visible}
              related={related?.connectors ?? null}
              onHover={setHover}
            >
              {lanes ? (
                <Box
                  display="grid"
                  columnGap={`${LANE_GAP}px`}
                  gridTemplateColumns={`${lane}px minmax(${POD_MIN}px, 1fr) ${lane}px`}
                  alignItems="start"
                >
                  <IncomingLane view={view} diagram={diagram} stacked={false} />
                  {pod}
                  <OutgoingLane
                    view={view}
                    diagram={diagram}
                    isolation={props.isolation}
                    stacked={false}
                  />
                </Box>
              ) : (
                <Box display="flex" flexDirection="column">
                  <IncomingLane view={view} diagram={diagram} stacked />
                  <FlowArrow color={FLOW_COLOR.incoming} down />
                  {pod}
                  <FlowArrow color={FLOW_COLOR.outgoing} down />
                  <OutgoingLane view={view} diagram={diagram} isolation={props.isolation} stacked />
                </Box>
              )}
            </ConnectorLayer>
          </FocusContext.Provider>
        </SocketsShown.Provider>
      </Box>
      <Box mt={GAP_MD}>
        <Legend items={LEGEND} />
      </Box>
    </Paper>
  );
}

function PodBox({ color, children }: { color: string; children: React.ReactNode }) {
  const ref = useAnchor(anchorOf.pod);
  return (
    <Box
      ref={ref}
      minWidth={0}
      p={GAP_MD}
      borderRadius={RADIUS}
      border={`${POD_BORDER}px solid ${alpha(color, STRONG)}`}
      bgcolor={alpha(color, SOFT)}
      fontSize={FONT_SM}
    >
      {children}
    </Box>
  );
}
