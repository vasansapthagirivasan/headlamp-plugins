/**
 * Small pieces shared by the page and the drawer: chips, times, links into Headlamp.
 */
import { K8s, Router } from '@kinvolk/headlamp-plugin/lib';
import { alpha, Box, Chip, Link as MuiLink, Theme, Tooltip, useTheme } from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { RELEASE_GROUP, RELEASE_PLURAL, StatusKind } from '../model/release';
import { Running, Tone } from '../model/running';

export function toneColor(theme: Theme, tone: Tone): string {
  const p = theme.palette;
  switch (tone) {
    case 'ok':
      return p.success.main;
    case 'warn':
      return p.warning.main;
    case 'bad':
      return p.error.main;
    case 'info':
      return p.info.main;
    default:
      return p.text.secondary;
  }
}

/** A chip with a status dot, tinted by tone; text stays readable in light and dark themes. */
export function ToneChip({ tone, label, title }: { tone: Tone; label: string; title?: string }) {
  const theme = useTheme();
  const c = toneColor(theme, tone);
  const chip = (
    <Chip
      size="small"
      label={
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
          <Box
            component="span"
            sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: c, flex: 'none' }}
          />
          {label}
        </Box>
      }
      sx={{
        height: 22,
        fontWeight: 600,
        fontSize: '0.75rem',
        bgcolor: alpha(c, tone === 'muted' || tone === 'idle' ? 0.12 : 0.16),
        color: tone === 'muted' || tone === 'idle' ? 'text.secondary' : 'text.primary',
        border: `1px solid ${alpha(c, 0.35)}`,
      }}
    />
  );
  return title ? (
    <Tooltip title={title}>
      <span>{chip}</span>
    </Tooltip>
  ) : (
    chip
  );
}

export const RunningChip = ({ running }: { running: Running }) => (
  <ToneChip tone={running.tone} label={running.label} title={running.reason} />
);

export const STATUS: Record<StatusKind, { label: string; tone: Tone }> = {
  healthy: { label: 'Healthy', tone: 'ok' },
  progressing: { label: 'Progressing', tone: 'info' },
  failed: { label: 'Failed', tone: 'bad' },
  suspended: { label: 'Suspended', tone: 'muted' },
  unknown: { label: 'Unknown', tone: 'muted' },
};

export function StatusChip({
  kind,
  reason,
  message,
}: {
  kind: StatusKind;
  reason?: string;
  message?: string;
}) {
  const s = STATUS[kind];
  const title = [reason, message].filter(Boolean).join(': ');
  return <ToneChip tone={s.tone} label={s.label} title={title || undefined} />;
}

/** A small outlined marker next to a name ("config-only", "duplicate"). */
export function Tag({ label, title }: { label: string; title: string }) {
  return (
    <Tooltip title={title}>
      <Chip
        size="small"
        variant="outlined"
        label={label}
        sx={{ height: 18, fontSize: '0.68rem', ml: 0.75, '& .MuiChip-label': { px: 0.75 } }}
      />
    </Tooltip>
  );
}

/** "35 s ago", "6 min ago", "2 h ago", "9 d ago". */
export function ago(t: number | string | undefined, now = Date.now()): string {
  const ms = typeof t === 'string' ? Date.parse(t) : t;
  if (!ms || Number.isNaN(ms)) return '—';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const clock = (t: number | string | undefined) => {
  const ms = typeof t === 'string' ? Date.parse(t) : t;
  return ms ? new Date(ms).toLocaleString() : '—';
};

/** Re-renders every few seconds, for relative times. */
export function useNow(everyMs = 5000): number {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** Headlamp's page of the release object. */
export const releaseURL = (namespace: string, name: string) =>
  Router.createRouteURL('customresource', {
    crd: `${RELEASE_PLURAL}.${RELEASE_GROUP}`,
    namespace,
    crName: name,
  });

/** Headlamp's own page for a core kind (Deployment, Pod, Namespace…), if it has one. */
export function resourceURL(kind: string, name: string, namespace?: string): string | undefined {
  // Headlamp's resource classes are heterogeneous; only construction and the link are used.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = (K8s.ResourceClasses as Record<string, any>)[kind];
  if (!cls) return undefined;
  if (cls.isNamespaced && !namespace) return undefined;
  try {
    const obj = new cls({
      kind,
      apiVersion: Array.isArray(cls.apiVersion) ? cls.apiVersion[0] : cls.apiVersion,
      metadata: { name, ...(cls.isNamespaced ? { namespace } : {}) },
    });
    return obj.getDetailsLink();
  } catch {
    return undefined;
  }
}

export function PageLink({
  to,
  children,
  onClick,
}: {
  to?: string;
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent) => void;
}) {
  return to ? (
    <MuiLink component={RouterLink} to={to} onClick={onClick} sx={{ fontWeight: 600 }}>
      {children}
    </MuiLink>
  ) : (
    <span>{children}</span>
  );
}

export function ResourceLink({
  kind,
  name,
  namespace,
}: {
  kind: string;
  name: string;
  namespace?: string;
}) {
  return <PageLink to={resourceURL(kind, name, namespace)}>{name}</PageLink>;
}
