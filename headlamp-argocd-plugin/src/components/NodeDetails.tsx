/**
 * Detail sections of the resource panel: containers (image, ports, requests and limits, state,
 * restarts, last exit), environment variables with where each comes from (Secret values are
 * never read or shown: only which Secret and key), conditions, and related objects as chips
 * that open in the tree.
 */
import { Icon } from '@iconify/react';
import { Box, Chip, Collapse, Theme, Tooltip, Typography } from '@mui/material';
import React from 'react';
import { imageShort } from '../model/display';
import { RelatedObject, Relation } from '../model/lanes';
import { KubeJson } from '../model/types';
import { age } from '../model/units';
import { errorText, kindShort, ResourceLink, warningText } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

function Section({
  title,
  count,
  children,
  open: initial = true,
}: {
  title: string;
  count?: string;
  children: React.ReactNode;
  open?: boolean;
}) {
  const [open, setOpen] = React.useState(initial);
  return (
    <Box sx={{ mt: 2 }}>
      <Box
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && setOpen(o => !o)}
        sx={{ display: 'flex', alignItems: 'center', gap: 0.75, cursor: 'pointer', mb: 0.75 }}
      >
        <Icon icon={open ? 'mdi:chevron-down' : 'mdi:chevron-right'} />
        <Typography variant="subtitle2">{title}</Typography>
        {count && (
          <Typography variant="caption" color="text.secondary">
            · {count}
          </Typography>
        )}
      </Box>
      <Collapse in={open}>
        <Box sx={{ pl: 3 }}>{children}</Box>
      </Collapse>
    </Box>
  );
}

const mono = { fontFamily: 'monospace', fontSize: '0.78rem' };

/** The pod spec of a pod or of a workload's template. */
export function podSpecFor(obj?: KubeJson): Any {
  const spec = (obj as Any)?.spec;
  if (!spec) return undefined;
  if (obj!.kind === 'Pod' || spec.containers) return spec;
  return spec.template?.spec || spec.jobTemplate?.spec?.template?.spec;
}

function resText(r?: { cpu?: string; memory?: string }) {
  if (!r || (!r.cpu && !r.memory)) return '-';
  return [r.cpu && `CPU ${r.cpu}`, r.memory && `Mem ${r.memory}`].filter(Boolean).join(', ');
}

function stateOf(s: Any): { text: string; color: string | ((t: Theme) => string) } {
  if (!s) return { text: 'not started', color: 'text.secondary' };
  if (s.state?.running)
    return s.ready
      ? { text: 'running · ready', color: 'success.main' }
      : { text: 'running · not ready', color: warningText };
  if (s.state?.waiting) return { text: s.state.waiting.reason || 'waiting', color: errorText };
  if (s.state?.terminated)
    return {
      text: `${s.state.terminated.reason || 'terminated'} (exit ${s.state.terminated.exitCode})`,
      color: s.state.terminated.exitCode === 0 ? 'text.secondary' : errorText,
    };
  return { text: 'unknown', color: 'text.secondary' };
}

/** One card per container: image, ports, requests / limits and, for pods, state and restarts. */
export function ContainersSection({ obj }: { obj?: KubeJson }) {
  const spec = podSpecFor(obj);
  if (!spec) return null;
  const isPod = obj!.kind === 'Pod';
  const statuses: Any[] = [
    ...((obj as Any).status?.initContainerStatuses || []),
    ...((obj as Any).status?.containerStatuses || []),
  ];
  const all: Array<{ c: Any; init: boolean }> = [
    ...(spec.initContainers || []).map((c: Any) => ({ c, init: true })),
    ...(spec.containers || []).map((c: Any) => ({ c, init: false })),
  ];
  return (
    <Section title="Containers" count={String(all.length)}>
      {all.map(({ c, init }) => {
        const s = statuses.find(x => x.name === c.name);
        const st = stateOf(s);
        const last = s?.lastState?.terminated;
        return (
          <Box
            key={c.name}
            sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.25, mb: 1 }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {c.name}
              </Typography>
              {init && <Chip size="small" label="init" sx={{ height: 18 }} />}
              {isPod && (
                <Typography variant="caption" sx={{ color: st.color }}>
                  {st.text}
                </Typography>
              )}
              {s?.restartCount > 0 && (
                <Typography variant="caption" sx={{ color: warningText }}>
                  ⟳ {s.restartCount}
                </Typography>
              )}
            </Box>
            <Tooltip title={c.image || ''}>
              <Typography sx={{ ...mono, color: 'text.secondary' }} noWrap>
                {c.image ? imageShort(c.image) : '-'}
              </Typography>
            </Tooltip>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: '80px 1fr',
                columnGap: 1,
                rowGap: 0.25,
                mt: 0.75,
              }}
            >
              {(c.ports || []).length > 0 && (
                <>
                  <Typography variant="caption" color="text.secondary">
                    Ports
                  </Typography>
                  <Typography variant="caption">
                    {c.ports
                      .map(
                        (p: Any) =>
                          `${p.name ? `${p.name} ` : ''}${p.containerPort}/${p.protocol || 'TCP'}`
                      )
                      .join(', ')}
                  </Typography>
                </>
              )}
              <Typography variant="caption" color="text.secondary">
                Requests
              </Typography>
              <Typography variant="caption">{resText(c.resources?.requests)}</Typography>
              <Typography variant="caption" color="text.secondary">
                Limits
              </Typography>
              <Typography variant="caption">{resText(c.resources?.limits)}</Typography>
              {last && (
                <>
                  <Typography variant="caption" color="text.secondary">
                    Last exit
                  </Typography>
                  <Typography variant="caption">
                    {last.reason || 'terminated'} · code {last.exitCode}
                    {last.finishedAt ? ` · ${age(last.finishedAt)} ago` : ''}
                  </Typography>
                </>
              )}
              {['livenessProbe', 'readinessProbe'].map(k =>
                c[k] ? (
                  <React.Fragment key={k}>
                    <Typography variant="caption" color="text.secondary">
                      {k === 'livenessProbe' ? 'Liveness' : 'Readiness'}
                    </Typography>
                    <Typography variant="caption">{probeText(c[k])}</Typography>
                  </React.Fragment>
                ) : null
              )}
            </Box>
          </Box>
        );
      })}
    </Section>
  );
}

function probeText(p: Any): string {
  const how = p.httpGet
    ? `HTTP ${p.httpGet.path || '/'} :${p.httpGet.port}`
    : p.tcpSocket
    ? `TCP :${p.tcpSocket.port}`
    : p.exec
    ? 'command'
    : p.grpc
    ? `gRPC :${p.grpc.port}`
    : '?';
  return `${how} · every ${p.periodSeconds || 10}s · fails after ${p.failureThreshold || 3}`;
}

interface EnvRow {
  container: string;
  name: string;
  value?: string;
  source: string;
  secret: boolean;
}

function envRows(spec: Any): EnvRow[] {
  const rows: EnvRow[] = [];
  for (const c of [...(spec.initContainers || []), ...(spec.containers || [])]) {
    for (const e of c.envFrom || []) {
      if (e.secretRef)
        rows.push({
          container: c.name,
          name: `${e.prefix || ''}*`,
          source: `all keys of Secret ${e.secretRef.name}`,
          secret: true,
        });
      if (e.configMapRef)
        rows.push({
          container: c.name,
          name: `${e.prefix || ''}*`,
          source: `all keys of ConfigMap ${e.configMapRef.name}`,
          secret: false,
        });
    }
    for (const e of c.env || []) {
      const v = e.valueFrom;
      if (!v)
        rows.push({
          container: c.name,
          name: e.name,
          value: e.value ?? '',
          source: 'value',
          secret: false,
        });
      else if (v.secretKeyRef)
        rows.push({
          container: c.name,
          name: e.name,
          source: `Secret ${v.secretKeyRef.name} · ${v.secretKeyRef.key}`,
          secret: true,
        });
      else if (v.configMapKeyRef)
        rows.push({
          container: c.name,
          name: e.name,
          source: `ConfigMap ${v.configMapKeyRef.name} · ${v.configMapKeyRef.key}`,
          secret: false,
        });
      else if (v.fieldRef)
        rows.push({
          container: c.name,
          name: e.name,
          source: `pod field ${v.fieldRef.fieldPath}`,
          secret: false,
        });
      else if (v.resourceFieldRef)
        rows.push({
          container: c.name,
          name: e.name,
          source: `resource ${v.resourceFieldRef.resource}`,
          secret: false,
        });
    }
  }
  return rows;
}

/**
 * Environment variables as the pod spec declares them, with where each comes from. Values from
 * Secrets are not read; only plain values written in the spec are shown.
 */
export function EnvSection({ obj }: { obj?: KubeJson }) {
  const spec = podSpecFor(obj);
  if (!spec) return null;
  const rows = envRows(spec);
  if (!rows.length) return null;
  const secrets = rows.filter(r => r.secret).length;
  const multi = new Set(rows.map(r => r.container)).size > 1;
  return (
    <Section
      title="Environment"
      count={`${rows.length} variables${secrets ? ` · ${secrets} from Secrets` : ''}`}
      open={false}
    >
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'minmax(120px, 40%) 1fr',
          columnGap: 1.5,
          rowGap: 0.5,
        }}
      >
        {rows.map((r, i) => (
          <React.Fragment key={i}>
            <Typography sx={{ ...mono, wordBreak: 'break-all' }}>
              {multi ? (
                <Box component="span" sx={{ color: 'text.secondary' }}>
                  {r.container}:{' '}
                </Box>
              ) : null}
              {r.name}
            </Typography>
            <Box sx={{ minWidth: 0 }}>
              {r.value !== undefined ? (
                <Typography sx={{ ...mono, wordBreak: 'break-all' }}>{r.value || '""'}</Typography>
              ) : (
                <Typography
                  variant="caption"
                  sx={{ color: r.secret ? warningText : 'text.secondary' }}
                >
                  {r.secret && (
                    <Icon icon="mdi:lock-outline" width={12} style={{ verticalAlign: -1 }} />
                  )}{' '}
                  {r.source}
                </Typography>
              )}
            </Box>
          </React.Fragment>
        ))}
      </Box>
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
        Values from Secrets are not shown.
      </Typography>
    </Section>
  );
}

/** status.conditions with reason, message and how long ago each changed. */
export function ConditionsSection({ obj }: { obj?: KubeJson }) {
  const conds: Any[] = (obj as Any)?.status?.conditions || [];
  if (!conds.length) return null;
  return (
    <Section title="Conditions" count={String(conds.length)}>
      {conds.map((c, i) => {
        const ok = c.status === 'True';
        const bad = !ok && !/^(Progressing)$/.test(c.type);
        return (
          <Box key={i} sx={{ display: 'flex', gap: 1, mb: 0.75 }}>
            <Box
              sx={{
                color: ok ? 'success.main' : bad ? warningText : 'text.secondary',
                pt: 0.25,
              }}
            >
              <Icon icon={ok ? 'mdi:check-circle' : 'mdi:alert-circle-outline'} width={16} />
            </Box>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2">
                {c.type}
                {c.reason && (
                  <Typography component="span" variant="caption" color="text.secondary">
                    {' '}
                    · {c.reason}
                  </Typography>
                )}
                {c.lastTransitionTime && (
                  <Typography component="span" variant="caption" color="text.secondary">
                    {' '}
                    · {age(c.lastTransitionTime)} ago
                  </Typography>
                )}
              </Typography>
              {c.message && (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ wordBreak: 'break-word' }}
                >
                  {c.message}
                </Typography>
              )}
            </Box>
          </Box>
        );
      })}
    </Section>
  );
}

const RELATION_LABEL: Record<Relation, string> = {
  uses: 'Uses',
  'exposed by': 'Exposed by',
  'used by': 'Used by',
  'sends traffic to': 'Sends traffic to',
};

/** Related objects as chips: those in the app open in the tree, others in Headlamp. */
export function RelatedSection({
  items,
  onOpen,
}: {
  items: RelatedObject[];
  onOpen: (id: string) => void;
}) {
  if (!items.length) return null;
  const groups = (Object.keys(RELATION_LABEL) as Relation[])
    .map(r => [r, items.filter(i => i.relation === r)] as const)
    .filter(([, list]) => list.length);
  return (
    <Section title="Related" count={String(items.length)}>
      {groups.map(([relation, list]) => (
        <Box key={relation} sx={{ mb: 1 }}>
          <Typography variant="caption" color="text.secondary">
            {RELATION_LABEL[relation]}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 0.25 }}>
            {list.map(r =>
              r.node ? (
                <Chip
                  key={r.id}
                  size="small"
                  variant="outlined"
                  color="info"
                  clickable
                  onClick={() => onOpen(r.id)}
                  label={`${kindShort(r.kind)}/ ${r.name}`}
                  title="Open in the tree"
                />
              ) : (
                <Chip
                  key={r.id}
                  size="small"
                  variant="outlined"
                  label={
                    <ResourceLink kind={r.kind} name={r.name} namespace={r.namespace}>
                      {`${kindShort(r.kind)}/ ${r.name}`}
                    </ResourceLink>
                  }
                  title="Not part of this application"
                />
              )
            )}
          </Box>
        </Box>
      ))}
      <Typography variant="caption" color="text.secondary">
        Outlined in blue in the tree.
      </Typography>
    </Section>
  );
}
