/** Shared building blocks so every module shares one native-Headlamp visual language. */
import { Icon } from '@iconify/react';
import { CommonComponents, Router } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  alpha,
  Box,
  Button,
  Chip,
  Collapse,
  IconButton,
  Link as MuiLink,
  Paper,
  Tab,
  Tabs,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React, { useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import { SnapshotState } from '../api/useSnapshot';
import { Finding, Severity } from '../model/findings';
import { HEADLAMP_ROUTE, moduleOf, NAV, RouteName } from '../resources';
import {
  FONT_SM,
  FONT_XS,
  GAP_LG,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_LG,
  ICON_MD,
  ICON_SM,
  ICON_XL,
  ICON_XS,
  RADIUS,
  TILE_MIN,
  WEIGHT_BOLD,
} from './layout';
import { kindStyle, SEVERITY_COLOR, SEVERITY_ICON, SEVERITY_LABEL } from './palette';
import { SettingsDialog } from './SettingsDialog';

const { Link } = CommonComponents;

const HEADER_ICON_BOX = 44;
const TAB_HEIGHT = 40;
const ACCENT_BORDER = 3;
const BG_ALPHA = 0.12;
const SOFT_ALPHA = 0.08;
const BORDER_ALPHA = 0.6;
const EMPTY_ICON = 52;
const EMPTY_PAD = 4;
const MAX_PROBLEMS_SHOWN = 6;

/** Tab strip linking every module; the active tab follows the URL. */
export function ModuleNav() {
  const history = useHistory();
  const location = useLocation();
  const urls = NAV.map(n => ({ ...n, url: Router.createRouteURL(n.route) }));
  const active = [...urls]
    .sort((a, b) => b.url.length - a.url.length)
    .find(n => location.pathname === n.url || location.pathname.startsWith(`${n.url}/`));
  return (
    <Tabs
      value={active?.route ?? false}
      onChange={(_, route: string) => {
        const target = urls.find(u => u.route === route);
        if (target) history.push(target.url);
      }}
      variant="scrollable"
      scrollButtons="auto"
      sx={{ mb: GAP_LG, borderBottom: 1, borderColor: 'divider', minHeight: TAB_HEIGHT }}
    >
      {urls.map(n => (
        <Tab
          key={n.route}
          value={n.route}
          label={n.label}
          icon={<Icon icon={n.icon} width={ICON_MD} />}
          iconPosition="start"
          sx={{ minHeight: TAB_HEIGHT, textTransform: 'none', fontWeight: WEIGHT_BOLD }}
        />
      ))}
    </Tabs>
  );
}

const STATUS_TEXT: Record<string, string> = {
  forbidden: 'no permission',
  'not-installed': 'not installed',
  error: 'failed',
  loading: 'loading',
  ok: 'stale',
};

/** What could not be read, and why. Optional APIs that are not installed are listed as info. */
export function SourceProblems({ state }: { state: SnapshotState }) {
  const [open, setOpen] = useState(false);
  const real = state.problems.filter(p => p.status !== 'not-installed');
  const missing = state.problems.filter(p => p.status === 'not-installed');
  if (!state.problems.length) return null;
  const severity = real.length ? 'warning' : 'info';
  const summary = [
    real.length
      ? `${real.length} list(s) could not be read (${real
          .map(p => `${p.label}: ${STATUS_TEXT[p.stale ? 'ok' : p.status]}`)
          .slice(0, MAX_PROBLEMS_SHOWN)
          .join(', ')}).`
      : '',
    missing.length ? `Not installed here: ${missing.map(p => p.label).join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Alert
      severity={severity}
      sx={{ mb: GAP_LG }}
      action={
        real.length ? (
          <Button size="small" color="inherit" onClick={() => setOpen(o => !o)}>
            {open ? 'Hide' : 'Details'}
          </Button>
        ) : undefined
      }
    >
      {summary} {real.length ? 'Everything shown is computed from what could be read.' : ''}
      <Collapse in={open}>
        <Box component="ul" m={0} mt={GAP_SM} pl={GAP_LG}>
          {real.map(p => (
            <li key={p.key}>
              <b>{p.label}</b>: {p.message ?? STATUS_TEXT[p.status]}
            </li>
          ))}
        </Box>
      </Collapse>
    </Alert>
  );
}

export function PageHeader(props: {
  route: RouteName;
  subtitle?: React.ReactNode;
  state?: SnapshotState;
  actions?: React.ReactNode;
}) {
  const mod = moduleOf(props.route);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const time = props.state?.updatedAt ? new Date(props.state.updatedAt).toLocaleTimeString() : '—';
  return (
    <>
      <Box display="flex" alignItems="center" gap={GAP_LG} flexWrap="wrap" mb={GAP_MD}>
        <Box
          width={HEADER_ICON_BOX}
          height={HEADER_ICON_BOX}
          borderRadius={RADIUS}
          display="flex"
          alignItems="center"
          justifyContent="center"
          bgcolor={alpha(mod.accent, BG_ALPHA)}
          color={mod.accent}
        >
          <Icon icon={mod.icon} width={ICON_XL} />
        </Box>
        <Box flex={1} minWidth={220}>
          <Typography variant="h4" component="h1" sx={{ fontWeight: WEIGHT_BOLD }}>
            {mod.label}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {props.subtitle ?? mod.summary}
          </Typography>
        </Box>
        {props.actions}
        {props.state && (
          <>
            <Tooltip title="Oldest data shown on this page; lists refresh in the background">
              <Chip
                variant="outlined"
                size="small"
                icon={<Icon icon="mdi:clock-outline" width={ICON_SM} />}
                label={`Updated ${time}`}
              />
            </Tooltip>
            <Button
              variant="contained"
              size="small"
              disableElevation
              onClick={props.state.refresh}
              startIcon={<Icon icon="mdi:refresh" width={ICON_MD} />}
              disabled={props.state.loading}
            >
              Refresh
            </Button>
          </>
        )}
        <Tooltip title="Toolkit settings">
          <IconButton size="small" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
            <Icon icon="mdi:cog-outline" width={ICON_LG} />
          </IconButton>
        </Tooltip>
      </Box>
      <ModuleNav />
      {props.state && <SourceProblems state={props.state} />}
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </>
  );
}

export function Panel(props: {
  title?: React.ReactNode;
  icon?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  pad?: boolean;
  accent?: string;
  subtitle?: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <Paper
      variant="outlined"
      sx={{
        borderRadius: RADIUS,
        overflowX: 'auto',
        borderTop: props.accent ? `${ACCENT_BORDER}px solid ${props.accent}` : undefined,
        bgcolor: theme.palette.background.paper,
        minWidth: 0,
      }}
    >
      {(props.title || props.actions) && (
        <Box display="flex" alignItems="center" gap={GAP_SM} px={GAP_LG} pt={GAP_MD} pb={GAP_XS}>
          {props.icon && (
            <Icon icon={props.icon} width={ICON_MD} color={theme.palette.text.secondary} />
          )}
          <Box flex={1} minWidth={0}>
            <Typography variant="subtitle1" sx={{ fontWeight: WEIGHT_BOLD }}>
              {props.title}
            </Typography>
            {props.subtitle && (
              <Typography variant="caption" color="text.secondary" component="div">
                {props.subtitle}
              </Typography>
            )}
          </Box>
          {props.actions}
        </Box>
      )}
      <Box px={props.pad === false ? 0 : GAP_LG} pb={props.pad === false ? 0 : GAP_LG} pt={GAP_XS}>
        {props.children}
      </Box>
    </Paper>
  );
}

export function StatTile(props: {
  icon: string;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  severity?: Severity;
  accent?: string;
  onClick?: () => void;
}) {
  const theme = useTheme();
  const color = props.severity
    ? SEVERITY_COLOR[props.severity]
    : props.accent ?? theme.palette.primary.main;
  const body = (
    <Paper
      variant="outlined"
      sx={{
        p: GAP_MD,
        borderRadius: RADIUS,
        height: '100%',
        borderLeft: `${ACCENT_BORDER}px solid ${color}`,
        bgcolor:
          props.severity && props.severity !== 'ok' ? alpha(color, SOFT_ALPHA) : 'background.paper',
        cursor: props.onClick ? 'pointer' : undefined,
        minWidth: 0,
      }}
    >
      <Box display="flex" alignItems="center" gap={GAP_SM} color={color}>
        <Icon icon={props.icon} width={ICON_MD} />
        <Typography variant="caption" sx={{ fontWeight: WEIGHT_BOLD, textTransform: 'uppercase' }}>
          {props.label}
        </Typography>
      </Box>
      <Typography variant="h5" sx={{ fontWeight: WEIGHT_BOLD, mt: GAP_XS }}>
        {props.value}
      </Typography>
      {props.sub && (
        <Typography variant="caption" color="text.secondary" component="div">
          {props.sub}
        </Typography>
      )}
    </Paper>
  );
  return props.onClick ? (
    <Box
      role="button"
      tabIndex={0}
      onClick={props.onClick}
      onKeyDown={e => {
        if (e.key === 'Enter') props.onClick?.();
      }}
    >
      {body}
    </Box>
  ) : (
    body
  );
}

export function TileGrid({
  children,
  min = TILE_MIN,
}: {
  children: React.ReactNode;
  min?: number;
}) {
  return (
    <Box
      display="grid"
      gap={GAP_MD}
      mb={GAP_LG}
      gridTemplateColumns={`repeat(auto-fill, minmax(${min}px, 1fr))`}
    >
      {children}
    </Box>
  );
}

export function SeverityChip({ severity, label }: { severity: Severity; label?: string }) {
  const color = SEVERITY_COLOR[severity];
  return (
    <Box
      component="span"
      display="inline-flex"
      alignItems="center"
      gap={GAP_XS}
      px={GAP_SM}
      py={0.25}
      borderRadius={RADIUS}
      fontSize={FONT_SM}
      fontWeight={WEIGHT_BOLD}
      color={color}
      border={`1px solid ${alpha(color, BORDER_ALPHA)}`}
      bgcolor={alpha(color, SOFT_ALPHA)}
      sx={{ whiteSpace: 'nowrap' }}
    >
      <Icon icon={SEVERITY_ICON[severity]} width={ICON_XS} />
      {label ?? SEVERITY_LABEL[severity]}
    </Box>
  );
}

export function SeverityIcon({ severity, title }: { severity: Severity; title?: string }) {
  const icon = (
    <Box component="span" display="inline-flex" color={SEVERITY_COLOR[severity]}>
      <Icon icon={SEVERITY_ICON[severity]} width={ICON_SM} />
    </Box>
  );
  return title ? <Tooltip title={title}>{icon}</Tooltip> : icon;
}

/** Small coloured pill, e.g. a port or a protocol. */
export function Pill({
  children,
  color,
  title,
}: {
  children: React.ReactNode;
  color: string;
  title?: string;
}) {
  const pill = (
    <Box
      component="span"
      px={0.75}
      py={0.125}
      borderRadius={RADIUS}
      fontSize={FONT_XS}
      fontWeight={WEIGHT_BOLD}
      color="#fff"
      bgcolor={color}
      sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
    >
      {children}
    </Box>
  );
  return title ? <Tooltip title={title}>{pill}</Tooltip> : pill;
}

export function KindIcon({ kind, size = ICON_SM }: { kind: string; size?: number }) {
  const s = kindStyle(kind);
  return (
    <Tooltip title={kind}>
      <Box component="span" display="inline-flex" color={s.color}>
        <Icon icon={s.icon} width={size} />
      </Box>
    </Tooltip>
  );
}

/** "Open in Headlamp" link to the native resource page, when Headlamp has one. */
export function ObjLink(props: {
  kind: string;
  name: string;
  namespace?: string;
  children?: React.ReactNode;
  icon?: boolean;
}) {
  const route = HEADLAMP_ROUTE[props.kind];
  const label = props.children ?? props.name;
  if (!route) return <span>{label}</span>;
  const params = props.namespace
    ? { namespace: props.namespace, name: props.name }
    : { name: props.name };
  return (
    <Link routeName={route} params={params}>
      {props.icon ? (
        <Box component="span" display="inline-flex" alignItems="center" gap={GAP_XS}>
          <KindIcon kind={props.kind} size={ICON_XS} />
          {label}
        </Box>
      ) : (
        label
      )}
    </Link>
  );
}

/** Link that opens another toolkit module focused on an object (query string). */
export function ModuleLink(props: {
  route: RouteName;
  query: Record<string, string | undefined>;
  children: React.ReactNode;
  title?: string;
}) {
  const history = useHistory();
  const qs = new URLSearchParams(
    Object.entries(props.query).filter((e): e is [string, string] => !!e[1])
  ).toString();
  const url = `${Router.createRouteURL(props.route)}${qs ? `?${qs}` : ''}`;
  const link = (
    <MuiLink
      component="button"
      underline="hover"
      onClick={() => history.push(url)}
      sx={{ verticalAlign: 'baseline', textAlign: 'left' }}
    >
      {props.children}
    </MuiLink>
  );
  return props.title ? <Tooltip title={props.title}>{link}</Tooltip> : link;
}

export function useQueryParams(): [
  URLSearchParams,
  (next: Record<string, string | undefined>) => void
] {
  const location = useLocation();
  const history = useHistory();
  const params = new URLSearchParams(location.search);
  const set = (next: Record<string, string | undefined>) => {
    const p = new URLSearchParams(location.search);
    Object.entries(next).forEach(([k, v]) => (v ? p.set(k, v) : p.delete(k)));
    history.replace({ pathname: location.pathname, search: p.toString() });
  };
  return [params, set];
}

export function EmptyState({
  icon,
  title,
  children,
}: {
  icon: string;
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <Box textAlign="center" py={EMPTY_PAD} color="text.secondary">
      <Icon icon={icon} width={EMPTY_ICON} />
      <Typography variant="subtitle1" sx={{ fontWeight: WEIGHT_BOLD, mt: GAP_SM }}>
        {title}
      </Typography>
      {children && (
        <Typography variant="body2" component="div">
          {children}
        </Typography>
      )}
    </Box>
  );
}

export function FindingList({ findings, empty }: { findings: Finding[]; empty?: string }) {
  if (!findings.length)
    return (
      <Box display="flex" alignItems="center" gap={GAP_SM} color="text.secondary">
        <SeverityIcon severity="ok" />
        <Typography variant="body2">{empty ?? 'No findings.'}</Typography>
      </Box>
    );
  return (
    <Box display="flex" flexDirection="column" gap={GAP_SM}>
      {findings.map((f, i) => (
        <Box key={`${f.text}-${i}`} display="flex" alignItems="flex-start" gap={GAP_SM}>
          <Box pt={0.25}>
            <SeverityIcon severity={f.severity} />
          </Box>
          <Typography variant="body2">{f.text}</Typography>
        </Box>
      ))}
    </Box>
  );
}

/** Two-column label/value list. */
export function KeyValues({ rows }: { rows: Array<[React.ReactNode, React.ReactNode]> }) {
  return (
    <Box
      display="grid"
      gridTemplateColumns="minmax(110px, max-content) 1fr"
      columnGap={GAP_LG}
      rowGap={GAP_XS}
      fontSize={FONT_SM + 1}
    >
      {rows.map(([k, v], i) => (
        <React.Fragment key={i}>
          <Typography variant="body2" color="text.secondary" component="div">
            {k}
          </Typography>
          <Typography
            variant="body2"
            component="div"
            sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
          >
            {v ?? '—'}
          </Typography>
        </React.Fragment>
      ))}
    </Box>
  );
}

export function Mono({ children }: { children: React.ReactNode }) {
  return (
    <Box
      component="span"
      fontFamily="monospace"
      fontSize={FONT_SM}
      sx={{ overflowWrap: 'anywhere' }}
    >
      {children}
    </Box>
  );
}

/** Legend row: colour swatch + label. */
export function Legend({
  items,
}: {
  items: Array<{ color: string; label: string; dashed?: boolean }>;
}) {
  return (
    <Box display="flex" flexWrap="wrap" gap={GAP_LG} alignItems="center">
      {items.map(i => (
        <Box key={i.label} display="flex" alignItems="center" gap={GAP_XS}>
          <Box
            width={ICON_SM}
            height={0}
            borderTop={`${ACCENT_BORDER}px ${i.dashed ? 'dashed' : 'solid'} ${i.color}`}
          />
          <Typography variant="caption" color="text.secondary">
            {i.label}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
