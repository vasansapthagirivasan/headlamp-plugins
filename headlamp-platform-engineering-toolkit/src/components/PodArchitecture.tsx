/**
 * The interactive Pod architecture view: configured incoming routing on the left, the Pod's
 * containers (init → sidecars → app, ephemeral) and volumes in the middle, and configured /
 * inferred / policy-derived outgoing relationships on the right. Each column names its
 * evidence so declared configuration is never read as observed traffic.
 */
import { Icon } from '@iconify/react';
import { alpha, Box, Chip, Paper, Tooltip, Typography } from '@mui/material';
import React from 'react';
import { Isolation, policyTypes } from '../model/netpol';
import { ContainerView, PodView, VOLUME_LABEL, VolumeView } from '../model/podArch';
import { IncomingPath, OutgoingTarget } from '../model/podTraffic';
import { formatCpu, formatMemory } from '../model/quantity';
import { ROUTES } from '../resources';
import { COLLAPSE_AT, ContainerTile } from './ContainerExplorer';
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
import { EVIDENCE_COLOR, kindStyle, NEUTRAL, SEVERITY_COLOR } from './palette';
import { ResourceMeter } from './ResourceMeter';
import { KindIcon, ModuleLink, ObjLink, Pill, SeverityChip } from './ui';

const COLUMN_MIN = 240;
const POD_MIN = 420;
const CARD_MIN = 230;
const BORDER = 2;
const SOFT = 0.06;
const MID = 0.35;
const IMAGE_CHARS = 48;

const clip = (s: string, n: number) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s);

function Column(props: {
  title: string;
  subtitle: string;
  color: string;
  icon: string;
  children: React.ReactNode;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{
        p: GAP_MD,
        borderRadius: RADIUS,
        borderColor: alpha(props.color, MID),
        borderWidth: BORDER,
        bgcolor: alpha(props.color, SOFT),
        minWidth: 0,
      }}
    >
      <Box display="flex" alignItems="center" gap={GAP_SM} mb={GAP_SM} color={props.color}>
        <Icon icon={props.icon} width={ICON_MD} />
        <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }}>
          {props.title}
        </Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" component="div" mb={GAP_SM}>
        {props.subtitle}
      </Typography>
      <Box display="flex" flexDirection="column" gap={GAP_SM}>
        {props.children}
      </Box>
    </Paper>
  );
}

function Node(props: {
  kind: string;
  title: React.ReactNode;
  lines?: React.ReactNode[];
  badge?: React.ReactNode;
  dashed?: boolean;
}) {
  const ks = kindStyle(props.kind);
  return (
    <Paper
      variant="outlined"
      sx={{
        p: GAP_SM,
        borderRadius: RADIUS,
        borderColor: alpha(ks.color, MID),
        borderStyle: props.dashed ? 'dashed' : 'solid',
        minWidth: 0,
      }}
    >
      <Box display="flex" alignItems="center" gap={GAP_XS}>
        <KindIcon kind={props.kind} />
        <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD, minWidth: 0 }} noWrap>
          {props.title}
        </Typography>
        <Box flex={1} />
        {props.badge}
      </Box>
      {props.lines?.map((l, i) => (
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
    </Paper>
  );
}

const Arrow = () => (
  <Box display="flex" justifyContent="center" color="text.secondary">
    <Icon icon="mdi:arrow-down" width={ICON_SM} />
  </Box>
);

function ContainerCard({ c, onOpen }: { c: ContainerView; onOpen?: () => void }) {
  const color = SEVERITY_COLOR[c.stateSeverity];
  return (
    <Paper
      variant="outlined"
      onClick={onOpen}
      sx={{
        p: GAP_SM,
        borderRadius: RADIUS,
        minWidth: 0,
        cursor: onOpen ? 'pointer' : undefined,
        '&:hover': onOpen ? { borderColor: color } : undefined,
      }}
    >
      <Box display="flex" alignItems="center" gap={GAP_XS} mb={GAP_XS}>
        <KindIcon kind="Container" />
        <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }} noWrap>
          {c.name}
        </Typography>
        <Box flex={1} />
        <Box
          component="span"
          fontSize={FONT_XS}
          fontWeight={WEIGHT_BOLD}
          color={color}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {c.state}
        </Box>
      </Box>
      <Tooltip title={`${c.image}${c.digest ? ` (${c.digest})` : ''}`}>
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
      <Typography variant="caption" color="text.secondary" component="div">
        Restarts {c.restarts}
        {c.lastTermination && ` · last ${c.lastTermination}`}
      </Typography>
      {c.ports.length > 0 && (
        <Box display="flex" gap={GAP_XS} flexWrap="wrap" my={GAP_XS}>
          {c.ports.map(p => (
            <Pill
              key={`${p.port}/${p.protocol}`}
              color={p.hostPort ? SEVERITY_COLOR.warning : kindStyle('Pod').color}
              title={`${p.name ?? 'unnamed'} ${p.port}/${p.protocol}${
                p.hostPort ? ` · hostPort ${p.hostPort}` : ''
              }`}
            >
              {p.port}/{p.protocol}
              {p.hostPort ? ` ⇢ host ${p.hostPort}` : ''}
            </Pill>
          ))}
        </Box>
      )}
      {c.role !== 'init' && c.role !== 'ephemeral' && (
        <Box display="flex" flexDirection="column" gap={GAP_XS} mt={GAP_XS}>
          <ResourceMeter label="CPU" r={c.cpu} format={formatCpu} />
          <ResourceMeter label="Memory" r={c.memory} format={formatMemory} />
        </Box>
      )}
    </Paper>
  );
}

const TILE_MIN = 170;

function Group({
  title,
  children,
  compact,
}: {
  title: string;
  children: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <Box>
      <Typography
        variant="caption"
        sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
        color="text.secondary"
      >
        {title}
      </Typography>
      <Box
        display="grid"
        gap={GAP_SM}
        mt={GAP_XS}
        gridTemplateColumns={`repeat(auto-fill, minmax(${compact ? TILE_MIN : CARD_MIN}px, 1fr))`}
      >
        {children}
      </Box>
    </Box>
  );
}

const EVIDENCE_TEXT: Record<OutgoingTarget['evidence'], string> = {
  configured: 'configured',
  observed: 'observed',
  inferred: 'inferred from env',
  policy: 'policy egress rule',
};

export function PodArchitecture(props: {
  view: PodView;
  incoming: IncomingPath[];
  outgoing: OutgoingTarget[];
  isolation: Isolation;
  onOpenContainer?: (name: string) => void;
}) {
  const { view } = props;
  const compact = view.containers.length > COLLAPSE_AT;
  const open = (c: ContainerView) =>
    props.onOpenContainer ? () => props.onOpenContainer?.(c.name) : undefined;
  const card = (c: ContainerView) =>
    compact ? (
      <ContainerTile key={c.name} c={c} onOpen={open(c) ?? (() => undefined)} />
    ) : (
      <ContainerCard key={c.name} c={c} onOpen={open(c)} />
    );
  const init = view.containers.filter(c => c.role === 'init');
  const sidecars = view.containers.filter(c => c.role === 'sidecar');
  const apps = view.containers.filter(c => c.role === 'app');
  const eph = view.containers.filter(c => c.role === 'ephemeral');
  const hostPorts = view.containers.flatMap(c => c.ports.filter(p => p.hostPort));

  return (
    <Box
      display="grid"
      gap={GAP_LG}
      gridTemplateColumns={{
        xs: '1fr',
        lg: `minmax(${COLUMN_MIN}px, 1fr) minmax(${POD_MIN}px, 2.2fr) minmax(${COLUMN_MIN}px, 1fr)`,
      }}
      alignItems="start"
    >
      <Column
        title="Incoming"
        subtitle="Configured routing (Ingress / Gateway routes → Service); endpoint readiness is observed from EndpointSlices."
        color={EVIDENCE_COLOR.configured}
        icon="mdi:login-variant"
      >
        {!props.incoming.length && !hostPorts.length && !view.pod.spec.hostNetwork && (
          <Typography variant="body2" color="text.secondary">
            No Service selects this Pod: it is reachable only by its IP.
          </Typography>
        )}
        {props.incoming.map(path => (
          <Box key={path.service.metadata.name} display="flex" flexDirection="column" gap={GAP_XS}>
            {path.routes.map((r, i) => (
              <React.Fragment key={`${r.via}-${r.viaName}-${r.host}-${r.path}-${i}`}>
                <Node
                  kind={r.via}
                  title={<ObjLink kind={r.via} namespace={r.viaNamespace} name={r.viaName} />}
                  lines={[
                    `${r.host}${r.path}${r.tls ? ' (TLS)' : ''}`,
                    r.parents.length ? `via ${r.parents.join(', ')}` : '',
                  ].filter(Boolean)}
                  badge={
                    r.accepted === false ? (
                      <SeverityChip severity="error" label="rejected" />
                    ) : undefined
                  }
                />
                <Arrow />
              </React.Fragment>
            ))}
            <Node
              kind="Service"
              title={
                <ModuleLink
                  route={ROUTES.services}
                  query={{ ns: path.service.metadata.namespace, name: path.service.metadata.name }}
                  title="Open in Service Topology"
                >
                  {path.service.metadata.name}
                </ModuleLink>
              }
              lines={[
                `${path.service.spec?.type ?? 'ClusterIP'} ${path.service.spec?.clusterIP ?? ''}`,
                path.ports.join(', '),
              ]}
              badge={
                <Tooltip title="Observed: this Pod's endpoint condition in the Service's EndpointSlices">
                  <span>
                    <SeverityChip {...ENDPOINT_CHIP[String(path.endpointReady)]} />
                  </span>
                </Tooltip>
              }
            />
          </Box>
        ))}
        {(hostPorts.length > 0 || view.pod.spec.hostNetwork) && (
          <Node
            kind="Node"
            title={view.node ?? 'node'}
            lines={[
              view.pod.spec.hostNetwork
                ? 'hostNetwork: every container port is a node port'
                : `hostPort ${hostPorts.map(p => `${p.hostPort}→${p.port}`).join(', ')}`,
            ]}
            badge={<SeverityChip severity="warning" label="host" />}
          />
        )}
      </Column>

      <Paper
        variant="outlined"
        sx={{
          p: GAP_MD,
          borderRadius: RADIUS,
          borderWidth: BORDER,
          borderColor: alpha(kindStyle('Pod').color, MID),
          minWidth: 0,
        }}
      >
        <Box display="flex" alignItems="center" gap={GAP_SM} mb={GAP_MD} flexWrap="wrap">
          <KindIcon kind="Pod" size={ICON_MD} />
          <Typography variant="subtitle1" sx={{ fontWeight: WEIGHT_BOLD }}>
            {view.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {view.ips.join(', ') || 'no IP'} · {view.node ?? 'unscheduled'}
          </Typography>
        </Box>
        <Box display="flex" flexDirection="column" gap={GAP_MD}>
          {init.length > 0 && (
            <Group
              compact={compact}
              title={`Init containers (${init.length}) · run in order before the app`}
            >
              {init.map((c, i) => (
                <Box key={c.name} display="flex" gap={GAP_XS} alignItems="stretch">
                  <Box
                    fontSize={FONT_SM}
                    fontWeight={WEIGHT_BOLD}
                    color="text.secondary"
                    pt={GAP_SM}
                  >
                    {i + 1}.
                  </Box>
                  <Box flex={1} minWidth={0}>
                    {card(c)}
                  </Box>
                </Box>
              ))}
            </Group>
          )}
          {sidecars.length > 0 && (
            <Group
              compact={compact}
              title={`Native sidecars (${sidecars.length}) · start before and outlive the app`}
            >
              {sidecars.map(card)}
            </Group>
          )}
          <Group compact={compact} title={`Application containers (${apps.length})`}>
            {apps.map(card)}
          </Group>
          {eph.length > 0 && (
            <Group compact={compact} title={`Ephemeral containers (${eph.length})`}>
              {eph.map(card)}
            </Group>
          )}
          {compact && (
            <Typography variant="caption" color="text.secondary">
              Compact view for {view.containers.length} containers: click one to open its details.
            </Typography>
          )}
          <Box>
            <Typography
              variant="caption"
              sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}
              color="text.secondary"
            >
              Volumes ({view.volumes.length})
            </Typography>
            <Box display="flex" gap={GAP_SM} flexWrap="wrap" mt={GAP_XS}>
              {!view.volumes.length && (
                <Typography variant="body2" color="text.secondary">
                  None
                </Typography>
              )}
              {view.volumes.map(v => (
                <Tooltip
                  key={v.name}
                  title={
                    v.mountedBy.length
                      ? v.mountedBy
                          .map(m => `${m.container}: ${m.path} (${m.readOnly ? 'RO' : 'RW'})`)
                          .join(' · ')
                      : 'Not mounted by any container'
                  }
                >
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={
                      <Icon
                        icon={kindStyle(VOLUME_KIND[v.type] ?? 'Volume').icon}
                        width={ICON_XS}
                      />
                    }
                    label={`${v.name} · ${VOLUME_LABEL[v.type]}${
                      v.source ? ` ${v.source}` : ''
                    } · ${mountMode(v)}`}
                    sx={{ borderColor: v.mountedBy.length ? undefined : NEUTRAL }}
                  />
                </Tooltip>
              ))}
            </Box>
          </Box>
        </Box>
      </Paper>

      <Column
        title="Outgoing"
        subtitle="Not observed traffic: Services found in env values (inferred) and NetworkPolicy egress rules (policy)."
        color={EVIDENCE_COLOR.observed}
        icon="mdi:logout-variant"
      >
        <Node
          kind="NetworkPolicy"
          title={props.isolation.egress ? 'Egress restricted' : 'Egress not restricted'}
          lines={[
            props.isolation.egress
              ? `By ${props.isolation.policies
                  .filter(p => policyTypes(p).includes('egress'))
                  .map(p => p.metadata.name)
                  .join(', ')}`
              : 'No NetworkPolicy selects this Pod for egress',
          ]}
          badge={<SeverityChip severity={props.isolation.egress ? 'ok' : 'info'} label="policy" />}
        />
        {props.outgoing.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            No Service or external host found in environment variables.
          </Typography>
        )}
        {props.outgoing.map((o, i) => (
          <Node
            key={`${o.kind}-${o.name}-${i}`}
            kind={o.kind === 'Policy' ? 'NetworkPolicy' : o.kind}
            dashed={o.evidence === 'inferred'}
            title={
              o.kind === 'Service' ? (
                <ModuleLink route={ROUTES.services} query={{ ns: o.namespace, name: o.name }}>
                  {o.name}
                  {o.namespace && o.namespace !== view.namespace ? `.${o.namespace}` : ''}
                </ModuleLink>
              ) : (
                o.name
              )
            }
            lines={[`${o.port ? `port ${o.port} · ` : ''}${o.detail}`]}
            badge={
              <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                {EVIDENCE_TEXT[o.evidence]}
              </Typography>
            }
          />
        ))}
      </Column>
    </Box>
  );
}

const ENDPOINT_CHIP: Record<string, { severity: 'ok' | 'warning' | 'info'; label: string }> = {
  true: { severity: 'ok', label: 'endpoint ready' },
  false: { severity: 'warning', label: 'not ready' },
  null: { severity: 'info', label: 'no endpoint' },
};

function mountMode(v: VolumeView): string {
  if (!v.mountedBy.length) return 'unmounted';
  return v.mountedBy.some(m => !m.readOnly) ? 'RW' : 'RO';
}

const VOLUME_KIND: Record<string, string> = {
  persistentVolumeClaim: 'PersistentVolumeClaim',
  configMap: 'ConfigMap',
  secret: 'Secret',
  hostPath: 'Node',
  projected: 'ServiceAccount',
};
