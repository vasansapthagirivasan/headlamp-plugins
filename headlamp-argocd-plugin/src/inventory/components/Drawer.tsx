/**
 * The row drawer: the release (versions, history, conditions, what it created), its workloads
 * with every container's image, and its pods, which are only read when the drawer opens.
 */
import { Icon } from '@iconify/react';
import { Utils } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  Chip,
  Drawer,
  IconButton,
  LinearProgress,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { errorText, getWorkload, listPods } from '../api';
import { Row } from '../model/inventory';
import { imageTag } from '../model/running';
import { PodJson, WorkloadJson } from '../model/types';
import { Workload } from '../model/workloads';
import { ago, clock, releaseURL, ResourceLink, RunningChip, StatusChip, Tag } from './parts';

const DEFAULT_CONTAINER = 'kubectl.kubernetes.io/default-container';

const INCLUSION: Record<Row['inclusion'], string> = {
  runtime: 'Runtime: it runs workloads.',
  'config-only': 'Config-only: its object list names no workload.',
  'inferred-runtime':
    'Runtime (assumed): its status has no object list and no labelled workload was found, but the release is not healthy, so it is not hidden.',
  'inferred-config':
    'Config-only (assumed): its status has no object list and no labelled workload was found.',
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box component="section" sx={{ mt: 2.5 }}>
      <Typography
        variant="overline"
        component="h3"
        sx={{ color: 'text.secondary', fontWeight: 700, letterSpacing: '0.06em', lineHeight: 2 }}
      >
        {title}
      </Typography>
      {children}
    </Box>
  );
}

function Facts({ items }: { items: Array<[string, React.ReactNode]> }) {
  return (
    <Box
      component="dl"
      sx={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '6px 12px', m: 0 }}
    >
      {items.map(([k, v]) => (
        <React.Fragment key={k}>
          <Typography component="dt" variant="body2" sx={{ color: 'text.secondary' }}>
            {k}
          </Typography>
          <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0 }}>
            {v}
          </Typography>
        </React.Fragment>
      ))}
    </Box>
  );
}

const Muted = ({ children }: { children: React.ReactNode }) => (
  <Box component="span" sx={{ color: 'text.secondary' }}>
    {children}
  </Box>
);

interface Detail {
  workload: Workload;
  json?: WorkloadJson;
  pods?: PodJson[];
  error?: string;
}

/** The full workloads and their pods, read when the drawer opens (cached like every read). */
function useDetail(cluster: string, row: Row | undefined): { details: Detail[]; loading: boolean } {
  const [state, setState] = React.useState<{ key?: string; details: Detail[]; loading: boolean }>({
    details: [],
    loading: false,
  });
  React.useEffect(() => {
    if (!row) return;
    let live = true;
    const ws = row.joined.workloads;
    setState({ key: row.key, details: ws.map(workload => ({ workload })), loading: !!ws.length });
    Promise.all(
      ws.map(async workload => {
        try {
          const json = await getWorkload(cluster, workload.kind, workload.namespace, workload.name);
          const sel = json.spec?.selector?.matchLabels || {};
          const pods = await listPods(cluster, workload.namespace, sel);
          return { workload, json, pods };
        } catch (e) {
          return { workload, error: errorText(e) };
        }
      })
    ).then(details => {
      if (live) setState({ key: row.key, details, loading: false });
    });
    return () => {
      live = false;
    };
  }, [cluster, row]);
  return state.key === row?.key ? state : { details: [], loading: !!row };
}

function mainOf(d: Detail, row: Row): string | undefined {
  const pinned = d.json?.spec?.template?.metadata?.annotations?.[DEFAULT_CONTAINER];
  if (pinned) return pinned;
  return row.images.main?.workload === d.workload.name ? row.images.main.container : undefined;
}

function WorkloadTable({ details, row }: { details: Detail[]; row: Row }) {
  return (
    <Table size="small" sx={{ '& td, & th': { px: 1, verticalAlign: 'top' } }}>
      <TableHead>
        <TableRow>
          <TableCell>Workload</TableCell>
          <TableCell>Ready</TableCell>
          <TableCell>Containers and images</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {details.map(d => {
          const containers =
            d.json?.spec?.template?.spec?.containers?.map(c => ({
              name: c.name,
              image: c.image || '',
            })) || d.workload.containers;
          const init = d.json?.spec?.template?.spec?.initContainers || [];
          const main = mainOf(d, row);
          return (
            <TableRow key={`${d.workload.kind}/${d.workload.name}`}>
              <TableCell sx={{ whiteSpace: 'nowrap' }}>
                <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                  {d.workload.kind}
                </Typography>
                <ResourceLink
                  kind={d.workload.kind}
                  name={d.workload.name}
                  namespace={d.workload.namespace}
                />
              </TableCell>
              <TableCell sx={{ whiteSpace: 'nowrap' }}>
                {d.workload.ready}/{d.workload.desired}
              </TableCell>
              <TableCell
                sx={{ fontFamily: 'monospace', fontSize: '0.78rem', wordBreak: 'break-all' }}
              >
                {containers.map(c => (
                  <div key={c.name}>
                    {c.name}
                    {c.name === main ? (
                      <Tag label="main" title="Stands for this release" />
                    ) : null}{' '}
                    <Muted>{c.image}</Muted>
                  </div>
                ))}
                {init.map(c => (
                  <div key={`init-${c.name}`}>
                    {c.name} <Tag label="init" title="Init container" /> <Muted>{c.image}</Muted>
                  </div>
                ))}
                {d.error ? <Muted>Details not loaded: {d.error}</Muted> : null}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function PodTable({ details, row }: { details: Detail[]; row: Row }) {
  const pods = details.flatMap(d =>
    (d.pods || []).map(p => ({ pod: p, main: mainOf(d, row) || d.workload.containers[0]?.name }))
  );
  if (!pods.length) return <Muted>No pods.</Muted>;
  const tags = new Set(
    pods.map(({ pod, main }) => {
      const c = pod.spec?.containers?.find(x => x.name === main) || pod.spec?.containers?.[0];
      return c?.image ? `${c.name}:${imageTag(c.image)}` : '';
    })
  );
  const mixed = [...tags].filter(Boolean).length > [...new Set(pods.map(p => p.main))].length;
  return (
    <>
      {mixed ? (
        <Alert severity="warning" sx={{ mb: 1, py: 0 }}>
          Pods run more than one version of the main container (a rollout in progress, or stuck).
        </Alert>
      ) : null}
      <Table size="small" sx={{ '& td, & th': { px: 1 } }}>
        <TableHead>
          <TableRow>
            <TableCell>Pod</TableCell>
            <TableCell>Ready</TableCell>
            <TableCell>Restarts</TableCell>
            <TableCell>Age</TableCell>
            <TableCell>Running image (main)</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {pods.map(({ pod, main }) => {
            const cs = pod.status?.containerStatuses || [];
            const ready = cs.filter(c => c.ready).length;
            const restarts = cs.reduce((s, c) => s + (c.restartCount || 0), 0);
            const c = pod.spec?.containers?.find(x => x.name === main) || pod.spec?.containers?.[0];
            return (
              <TableRow key={pod.metadata.uid || pod.metadata.name}>
                <TableCell sx={{ wordBreak: 'break-all' }}>
                  <ResourceLink
                    kind="Pod"
                    name={pod.metadata.name}
                    namespace={pod.metadata.namespace}
                  />
                </TableCell>
                <TableCell>
                  {ready}/{pod.spec?.containers?.length || cs.length}
                  {pod.status?.phase && pod.status.phase !== 'Running' ? (
                    <Muted> · {pod.status.phase}</Muted>
                  ) : null}
                </TableCell>
                <TableCell>{restarts}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {ago(pod.status?.startTime || pod.metadata.creationTimestamp).replace(' ago', '')}
                </TableCell>
                <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>
                  {c?.image ? `${c.name}:${imageTag(c.image)}` : '—'}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </>
  );
}

function objectCounts(row: Row): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const o of row.objects || []) m.set(o.kind, (m.get(o.kind) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function ReleaseDrawer({ row, onClose }: { row?: Row; onClose: () => void }) {
  const cluster = Utils.getCluster() || '';
  const { details, loading } = useDetail(cluster, row);
  return (
    <Drawer
      anchor="right"
      open={!!row}
      onClose={onClose}
      // Above Headlamp's app bar, which sits over ordinary drawers.
      sx={{ zIndex: theme => theme.zIndex.modal }}
      PaperProps={{ sx: { width: { xs: '100%', sm: 680 }, p: { xs: 2, sm: 3 } } }}
    >
      {row ? (
        <Box role="region" aria-label={`Release ${row.name}`}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                HelmRelease · {row.namespace}
              </Typography>
              <Typography
                variant="h5"
                component="h2"
                sx={{ fontWeight: 600, wordBreak: 'break-all' }}
              >
                {row.name}
              </Typography>
              <Box
                sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mt: 0.75 }}
              >
                <StatusChip {...row.status} />
                <RunningChip running={row.running} />
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {[row.software, row.client, `instance ${row.instance}`]
                    .filter(Boolean)
                    .join(' · ')}
                </Typography>
              </Box>
            </Box>
            <Button
              size="small"
              variant="outlined"
              component={RouterLink}
              to={releaseURL(row.namespace, row.name)}
              endIcon={<Icon icon="mdi:open-in-new" width={16} />}
              sx={{ whiteSpace: 'nowrap' }}
            >
              Open release
            </Button>
            <IconButton aria-label="Close" onClick={onClose} size="small">
              <Icon icon="mdi:close" width={20} />
            </IconButton>
          </Box>

          {row.status.kind === 'failed' && row.status.message ? (
            <Alert severity="error" sx={{ mt: 2 }}>
              {row.status.message}
            </Alert>
          ) : null}

          <Section title="Release">
            <Facts
              items={[
                [
                  'Chart',
                  <>
                    {row.chart || '—'} <b>{row.version || ''}</b>
                    {row.appVersion ? <Muted> · app version {row.appVersion}</Muted> : null}
                  </>,
                ],
                [
                  'Previous',
                  row.previous ? (
                    <>
                      {row.previous}
                      {row.previousApp ? <Muted> (app {row.previousApp})</Muted> : null}
                    </>
                  ) : (
                    <Muted>none in the release history</Muted>
                  ),
                ],
                [
                  'Deployed',
                  row.deployedAt ? (
                    <>
                      {clock(row.deployedAt)} <Muted>· {ago(row.deployedAt)}</Muted>
                      {row.action ? <Muted> · {row.action}</Muted> : null}
                    </>
                  ) : (
                    <Muted>unknown</Muted>
                  ),
                ],
                [
                  'Client',
                  row.client ? (
                    <>
                      {row.client} <Muted>· from {row.clientFrom}</Muted>
                    </>
                  ) : (
                    <Muted>not set</Muted>
                  ),
                ],
                [
                  'Instance',
                  <>
                    {row.instance}{' '}
                    <Muted>
                      · {row.instanceFrom ? `from ${row.instanceFrom}` : 'the release name'}
                    </Muted>
                  </>,
                ],
                [
                  'Namespaces',
                  row.target === row.namespace
                    ? `release and workloads in ${row.namespace}`
                    : `release in ${row.namespace} · workloads in ${row.target}`,
                ],
                ['Classified', INCLUSION[row.inclusion]],
              ]}
            />
          </Section>

          <Section title="History">
            {row.history.length ? (
              <Box component="ol" sx={{ m: 0, pl: 2.5 }}>
                {row.history.map((h, i) => (
                  <Box component="li" key={`${h.version ?? i}`} sx={{ mb: 0.5 }}>
                    <Typography variant="body2">
                      <b>{h.chartVersion || '—'}</b>
                      <Muted>
                        {' '}
                        · {[h.action, h.status].filter(Boolean).join(' · ') || 'unknown'}
                        {h.lastDeployed ? ` · ${clock(h.lastDeployed)}` : ''}
                        {h.appVersion ? ` · app ${h.appVersion}` : ''}
                      </Muted>
                    </Typography>
                  </Box>
                ))}
              </Box>
            ) : (
              <Muted>The release keeps no history.</Muted>
            )}
          </Section>

          <Section title="Conditions">
            {(row.release.status?.conditions || []).length ? (
              (row.release.status?.conditions || []).map(c => (
                <Typography key={c.type} variant="body2" sx={{ mb: 0.5 }}>
                  <b>{c.type}</b> {c.status}
                  <Muted>
                    {c.reason ? ` · ${c.reason}` : ''}
                    {c.message ? ` · ${c.message}` : ''}
                  </Muted>
                </Typography>
              ))
            ) : (
              <Muted>None reported.</Muted>
            )}
          </Section>

          <Section title="Objects it created">
            {row.objects ? (
              row.objects.length ? (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                  {objectCounts(row).map(([kind, n]) => (
                    <Chip
                      key={kind}
                      size="small"
                      variant="outlined"
                      label={kind === 'Secret' ? `${kind} ${n} · count only` : `${kind} ${n}`}
                    />
                  ))}
                </Box>
              ) : (
                <Muted>None.</Muted>
              )
            ) : (
              <Muted>
                The release's status has no object list; its workloads were found by the labels the
                release controller puts on them.
              </Muted>
            )}
          </Section>

          <Section title="Workloads">
            {row.joined.workloads.length ? (
              <WorkloadTable details={details} row={row} />
            ) : row.joined.untracked.length ? null : (
              <Muted>{row.running.reason}</Muted>
            )}
            {row.joined.untracked.length ? (
              <Typography variant="body2" sx={{ mt: row.joined.workloads.length ? 1 : 0 }}>
                <Muted>
                  {row.joined.workloads.length ? 'Also runs' : 'Runs'}{' '}
                  {row.joined.untracked.map(o => `${o.kind} ${o.name}`).join(', ')}; their state is
                  not tracked yet.
                </Muted>
              </Typography>
            ) : null}
          </Section>

          {row.joined.workloads.length ? (
            <Section title="Pods">
              {loading ? (
                <LinearProgress sx={{ my: 1 }} />
              ) : (
                <PodTable details={details} row={row} />
              )}
            </Section>
          ) : null}

          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 3 }}>
            Names in blue open their Headlamp page. Esc closes this panel.
          </Typography>
        </Box>
      ) : null}
    </Drawer>
  );
}
