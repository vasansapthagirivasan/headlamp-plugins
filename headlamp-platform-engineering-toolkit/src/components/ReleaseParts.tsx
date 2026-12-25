/**
 * Building blocks of the Release Management page: status and source badges, the chronological
 * cluster timeline, a release's revision history, the revision comparison (versions, images,
 * Pod template, rendered manifests) and the resource / Pod navigation table.
 */
import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Chip,
  Collapse,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import React, { useState } from 'react';
import { RecordState } from '../api/useHelmRecords';
import { formatAge } from '../model/age';
import { plural, Severity } from '../model/findings';
import { FieldChange, shortPath } from '../model/release/diff';
import { compareURL } from '../model/release/git';
import { Comparison, ResourceChange, SOURCE_LABEL, TimelineEntry } from '../model/release/releases';
import {
  Release,
  ReleaseRevision,
  ReleaseSource,
  ReleaseStatus,
  ResourceRef,
  RevisionState,
} from '../model/release/types';
import { Pod } from '../model/types';
import { ROUTES } from '../resources';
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
import { KindIcon, ModuleLink, Mono, ObjLink, SeverityChip } from './ui';

export const STATUS_SEVERITY: Record<ReleaseStatus, Severity> = {
  healthy: 'ok',
  progressing: 'info',
  degraded: 'warning',
  failed: 'error',
  suspended: 'info',
  unknown: 'info',
};

export const STATUS_LABEL: Record<ReleaseStatus, string> = {
  healthy: 'Healthy',
  progressing: 'Progressing',
  degraded: 'Degraded',
  failed: 'Failed',
  suspended: 'Suspended',
  unknown: 'Unknown',
};

export const SOURCE_STYLE: Record<ReleaseSource, { icon: string; color: string }> = {
  argocd: { icon: 'mdi:source-branch-sync', color: '#EF7B4D' },
  'flux-helm': { icon: 'mdi:ship-wheel', color: '#5468FF' },
  'flux-kustomize': { icon: 'mdi:layers-outline', color: '#5468FF' },
  helm: { icon: 'mdi:ship-wheel', color: '#0F9BD7' },
  workload: { icon: 'mdi:rocket-launch-outline', color: '#22C55E' },
};

const STATE_COLOR: Record<RevisionState, string> = {
  current: SEVERITY_COLOR.ok,
  superseded: NEUTRAL,
  failed: SEVERITY_COLOR.error,
  pending: SEVERITY_COLOR.info,
  unknown: NEUTRAL,
};

const SOFT = 0.1;
const DOT = 12;
const LINE = 2;
const FIELD_LIMIT = 40;
const VALUE_CHARS = 90;
const HALO = 0.3;
const HALO_PX = 3;
const SHA_SHORT = 7;
const MARK_W = 4;
const SELECT_MIN = 260;

const clip = (s: string | undefined, n = VALUE_CHARS) =>
  s && s.length > n ? `${s.slice(0, n - 1)}…` : s ?? '';

export function SourceBadge({ source }: { source: ReleaseSource }) {
  const st = SOURCE_STYLE[source];
  return (
    <Box
      component="span"
      display="inline-flex"
      alignItems="center"
      gap={GAP_XS}
      px={GAP_SM}
      py={0.25}
      borderRadius={RADIUS}
      fontSize={FONT_XS}
      fontWeight={WEIGHT_BOLD}
      color={st.color}
      bgcolor={alpha(st.color, SOFT)}
      sx={{ whiteSpace: 'nowrap' }}
    >
      <Icon icon={st.icon} width={ICON_XS} />
      {SOURCE_LABEL[source]}
    </Box>
  );
}

export const StatusChip = ({ status }: { status: ReleaseStatus }) => (
  <SeverityChip severity={STATUS_SEVERITY[status]} label={STATUS_LABEL[status]} />
);

export function VersionChips({ r }: { r?: ReleaseRevision }) {
  if (!r)
    return (
      <Typography variant="body2" color="text.secondary">
        —
      </Typography>
    );
  return (
    <Box display="flex" gap={GAP_XS} flexWrap="wrap">
      {r.versions.map(v => (
        <Tooltip key={`${v.kind}${v.label}`} title={v.repo ? `${v.kind} from ${v.repo}` : v.kind}>
          {v.url ? (
            <Chip
              size="small"
              component="a"
              href={v.url}
              target="_blank"
              rel="noopener noreferrer"
              clickable
              label={v.label}
            />
          ) : (
            <Chip size="small" label={v.label} />
          )}
        </Tooltip>
      ))}
    </Box>
  );
}

const when = (at?: string) =>
  at ? `${new Date(at).toLocaleString()} (${formatAge(at)} ago)` : 'time not recorded';

// ---------------------------------------------------------------------------------------------
// Cluster timeline

export function ClusterTimeline(props: {
  entries: TimelineEntry[];
  onOpen: (e: TimelineEntry) => void;
  limit: number;
}) {
  if (!props.entries.length)
    return (
      <Typography variant="body2" color="text.secondary">
        No revision with a recorded time in this window.
      </Typography>
    );
  let lastDay = '';
  return (
    <Box>
      {props.entries.slice(0, props.limit).map((e, i) => {
        const day = new Date(e.at).toLocaleDateString();
        const header = day !== lastDay;
        lastDay = day;
        const color = STATE_COLOR[e.revision.state];
        return (
          <React.Fragment key={`${e.release.id}${e.revision.id}`}>
            {header && (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontWeight: WEIGHT_BOLD }}
                component="div"
                mt={i ? GAP_SM : 0}
              >
                {day}
              </Typography>
            )}
            <Box
              display="flex"
              gap={GAP_SM}
              role="button"
              onClick={() => props.onOpen(e)}
              sx={{
                cursor: 'pointer',
                borderRadius: RADIUS,
                '&:hover': { bgcolor: 'action.hover' },
              }}
              px={GAP_XS}
            >
              <Box display="flex" flexDirection="column" alignItems="center" pt={0.75}>
                <Box width={DOT} height={DOT} borderRadius="50%" bgcolor={color} />
                <Box flex={1} width={LINE} bgcolor="divider" />
              </Box>
              <Box minWidth={0} flex={1} pb={GAP_SM}>
                <Box display="flex" gap={GAP_XS} alignItems="center" flexWrap="wrap">
                  <Typography variant="caption" color="text.secondary">
                    {new Date(e.at).toLocaleTimeString()}
                  </Typography>
                  <Icon
                    icon={SOURCE_STYLE[e.release.source].icon}
                    width={ICON_XS}
                    color={SOURCE_STYLE[e.release.source].color}
                  />
                  <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }} noWrap>
                    {e.release.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {e.revision.label}
                  </Typography>
                  {e.revision.state === 'failed' && (
                    <SeverityChip severity="error" label="failed" />
                  )}
                </Box>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  component="div"
                  sx={{ overflowWrap: 'anywhere' }}
                >
                  {e.summary}
                </Typography>
              </Box>
            </Box>
          </React.Fragment>
        );
      })}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Revision history of one release

export function RevisionHistory(props: {
  release: Release;
  onCompare: (from: ReleaseRevision, to: ReleaseRevision) => void;
}) {
  const { release } = props;
  const current = release.current;
  if (!release.revisions.length)
    return (
      <Typography variant="body2" color="text.secondary">
        {release.source === 'workload'
          ? release.historyNote
          : `${SOURCE_LABEL[release.source]} recorded no revision yet.`}
      </Typography>
    );
  return (
    <Box>
      <Typography variant="caption" color="text.secondary" component="p" mb={GAP_SM}>
        {release.historyNote}
      </Typography>
      {release.revisions.map((r, i) => {
        const older = release.revisions.slice(i + 1).find(x => x.state !== 'failed');
        const compareLink =
          r.git?.commit && older?.git?.commit
            ? compareURL(r.git.repo, older.git.commit, r.git.commit)
            : undefined;
        return (
          <Box key={r.id} display="flex" gap={GAP_MD}>
            <Box display="flex" flexDirection="column" alignItems="center" pt={0.75}>
              <Box
                width={DOT}
                height={DOT}
                borderRadius="50%"
                bgcolor={STATE_COLOR[r.state]}
                boxShadow={
                  r.state === 'current'
                    ? `0 0 0 ${HALO_PX}px ${alpha(SEVERITY_COLOR.ok, HALO)}`
                    : undefined
                }
              />
              {i < release.revisions.length - 1 && <Box flex={1} width={LINE} bgcolor="divider" />}
            </Box>
            <Box pb={GAP_MD} minWidth={0} flex={1}>
              <Box display="flex" gap={GAP_SM} alignItems="center" flexWrap="wrap">
                <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                  {r.label}
                </Typography>
                <Chip
                  size="small"
                  variant="outlined"
                  label={r.state === 'current' ? 'running now' : r.status ?? r.state}
                  color={r.state === 'failed' ? 'error' : 'default'}
                />
                <Typography variant="caption" color="text.secondary">
                  {when(r.at)}
                  {r.initiator ? ` · ${r.initiator}` : ''}
                </Typography>
                <Box flex={1} />
                {current && r.id !== current.id && (
                  <Typography
                    variant="caption"
                    color="primary"
                    role="button"
                    sx={{ cursor: 'pointer' }}
                    onClick={() => props.onCompare(r, current)}
                  >
                    compare with current
                  </Typography>
                )}
                {older && (
                  <Typography
                    variant="caption"
                    color="primary"
                    role="button"
                    sx={{ cursor: 'pointer' }}
                    onClick={() => props.onCompare(older, r)}
                  >
                    what changed
                  </Typography>
                )}
              </Box>
              <Box mt={GAP_XS}>
                <VersionChips r={r} />
              </Box>
              {r.changeCause && (
                <Typography variant="caption" color="text.secondary" component="div">
                  change-cause: {r.changeCause}
                </Typography>
              )}
              {r.message && (
                <Typography
                  variant="caption"
                  color={r.state === 'failed' ? 'error' : 'text.secondary'}
                  component="div"
                  sx={{ overflowWrap: 'anywhere' }}
                >
                  {r.message}
                </Typography>
              )}
              <Box display="flex" gap={GAP_MD} flexWrap="wrap">
                {r.git?.commitUrl && (
                  <Typography
                    variant="caption"
                    component="a"
                    href={r.git.commitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    commit {r.git.commit?.slice(0, SHA_SHORT)}
                  </Typography>
                )}
                {compareLink && (
                  <Typography
                    variant="caption"
                    component="a"
                    href={compareLink}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Git compare with {older?.label}
                  </Typography>
                )}
              </Box>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Comparison

const CHANGE_COLOR: Record<string, string> = {
  added: SEVERITY_COLOR.ok,
  removed: SEVERITY_COLOR.error,
  changed: SEVERITY_COLOR.warning,
};

function Unavailable({ text }: { text?: string }) {
  return (
    <Box display="flex" gap={GAP_XS} alignItems="center" color="text.secondary">
      <Icon icon="mdi:help-circle-outline" width={ICON_SM} />
      <Typography variant="body2" color="text.secondary">
        Not available: {text}
      </Typography>
    </Box>
  );
}

function NoChange({ what }: { what: string }) {
  return (
    <Box display="flex" gap={GAP_XS} alignItems="center" color={SEVERITY_COLOR.ok}>
      <Icon icon="mdi:check" width={ICON_SM} />
      <Typography variant="body2">No {what} changed between these revisions.</Typography>
    </Box>
  );
}

export function FieldTable({ changes }: { changes: FieldChange[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, FIELD_LIMIT);
  return (
    <Box sx={{ overflowX: 'auto' }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            {['', 'Field', 'Before', 'After'].map(h => (
              <TableCell key={h}>{h}</TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {shown.map(c => (
            <TableRow key={c.path}>
              <TableCell sx={{ width: MARK_W, p: 0, bgcolor: CHANGE_COLOR[c.kind] }} />
              <TableCell>
                <Mono>{shortPath(c.path)}</Mono>
              </TableCell>
              <TableCell sx={{ color: 'text.secondary' }}>
                <Mono>{clip(c.from) || '—'}</Mono>
              </TableCell>
              <TableCell>
                <Mono>{clip(c.to) || '—'}</Mono>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {changes.length > FIELD_LIMIT && (
        <Typography
          variant="caption"
          color="primary"
          role="button"
          sx={{ cursor: 'pointer' }}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show fewer' : `Show all ${changes.length} fields`}
        </Typography>
      )}
    </Box>
  );
}

function ResourceChangeRow({ c }: { c: ResourceChange }) {
  const [open, setOpen] = useState(false);
  return (
    <Paper
      variant="outlined"
      sx={{ borderRadius: RADIUS, borderLeft: `3px solid ${CHANGE_COLOR[c.change]}` }}
    >
      <Box
        display="flex"
        alignItems="center"
        gap={GAP_SM}
        px={GAP_MD}
        py={GAP_XS}
        role="button"
        sx={{ cursor: c.fields.length ? 'pointer' : 'default' }}
        onClick={() => setOpen(!open)}
      >
        {c.fields.length > 0 && (
          <Icon icon={open ? 'mdi:chevron-down' : 'mdi:chevron-right'} width={ICON_SM} />
        )}
        <KindIcon kind={c.ref.kind} />
        <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
          {c.ref.kind}/{c.ref.name}
        </Typography>
        <Box flex={1} />
        <Typography
          variant="caption"
          sx={{ color: CHANGE_COLOR[c.change], fontWeight: WEIGHT_BOLD }}
        >
          {c.change}
          {c.fields.length ? ` · ${plural(c.fields.length, 'field')}` : ''}
        </Typography>
      </Box>
      <Collapse in={open} unmountOnExit>
        <Box px={GAP_MD} pb={GAP_SM}>
          <FieldTable changes={c.fields} />
        </Box>
      </Collapse>
    </Paper>
  );
}

function Section(props: {
  title: string;
  icon: string;
  children: React.ReactNode;
  count?: number;
}) {
  return (
    <Box>
      <Box display="flex" alignItems="center" gap={GAP_XS} mb={GAP_SM}>
        <Icon icon={props.icon} width={ICON_SM} />
        <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }}>
          {props.title}
          {props.count !== undefined ? ` (${props.count})` : ''}
        </Typography>
      </Box>
      {props.children}
    </Box>
  );
}

export function ComparisonView(props: {
  release: Release;
  comparison: Comparison;
  from: string;
  to: string;
  onFrom: (id: string) => void;
  onTo: (id: string) => void;
  childDiffs: Array<{ release: Release; comparison: Comparison | null }>;
  helm: Map<string, RecordState>;
}) {
  const { comparison: c, release } = props;
  const options = release.revisions.map(r => (
    <MenuItem key={r.id} value={r.id}>
      {r.label} · {r.versions.map(v => v.label).join(', ') || r.status}
    </MenuItem>
  ));
  const gitFrom = c.from.git?.commit;
  const gitTo = c.to.git?.commit;
  const gitCompare = gitFrom && gitTo ? compareURL(c.to.git?.repo, gitFrom, gitTo) : undefined;
  return (
    <Box display="flex" flexDirection="column" gap={GAP_LG}>
      <Box display="flex" gap={GAP_MD} flexWrap="wrap" alignItems="center">
        <TextField
          select
          size="small"
          label="From (older)"
          value={props.from}
          onChange={e => props.onFrom(e.target.value)}
          sx={{ minWidth: SELECT_MIN }}
        >
          {options}
        </TextField>
        <Icon icon="mdi:arrow-right" width={ICON_SM} />
        <TextField
          select
          size="small"
          label="To (newer)"
          value={props.to}
          onChange={e => props.onTo(e.target.value)}
          sx={{ minWidth: SELECT_MIN }}
        >
          {options}
        </TextField>
        {gitCompare && (
          <Typography
            variant="body2"
            component="a"
            href={gitCompare}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Git compare
          </Typography>
        )}
      </Box>
      <Section title="Versions" icon="mdi:tag-multiple-outline">
        {c.versions.length ? (
          <Box display="flex" flexDirection="column" gap={GAP_XS}>
            {c.versions.map(v => (
              <Box
                key={`${v.kind}${v.from}${v.to}`}
                display="flex"
                gap={GAP_SM}
                alignItems="center"
                flexWrap="wrap"
              >
                <Chip size="small" label={v.kind} />
                <Mono>{v.from ?? '∅'}</Mono>
                <Icon icon="mdi:arrow-right" width={ICON_XS} />
                <Mono>{v.to ?? '∅'}</Mono>
              </Box>
            ))}
          </Box>
        ) : (
          <NoChange what="version" />
        )}
      </Section>
      <Section title="Container images" icon="mdi:docker" count={c.images?.length}>
        {c.images === null && <Unavailable text={c.unavailable.images} />}
        {c.images && !c.images.length && <NoChange what="image" />}
        {c.images?.map(i => (
          <Box key={i.container} display="flex" gap={GAP_SM} alignItems="center" flexWrap="wrap">
            <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
              {i.container}
            </Typography>
            <Mono>{i.from ?? '(new container)'}</Mono>
            <Icon icon="mdi:arrow-right" width={ICON_XS} />
            <Mono>{i.to ?? '(removed)'}</Mono>
          </Box>
        ))}
      </Section>
      {(c.template !== null || release.source === 'workload') && (
        <Section
          title="Pod template (configuration)"
          icon="mdi:file-cog-outline"
          count={c.template?.length}
        >
          {c.template === null && <Unavailable text={c.unavailable.template} />}
          {c.template && !c.template.length && <NoChange what="field" />}
          {c.template && c.template.length > 0 && <FieldTable changes={c.template} />}
        </Section>
      )}
      {release.source !== 'workload' && (
        <Section
          title="Rendered resources (manifest)"
          icon="mdi:file-tree-outline"
          count={c.manifests?.length}
        >
          {c.manifests === null && <Unavailable text={c.unavailable.manifests} />}
          {c.manifests && !c.manifests.length && <NoChange what="resource" />}
          <Box display="flex" flexDirection="column" gap={GAP_XS}>
            {c.manifests?.map(m => (
              <ResourceChangeRow key={`${m.ref.kind}${m.ref.namespace}${m.ref.name}`} c={m} />
            ))}
          </Box>
          {c.manifests && (
            <Typography variant="caption" color="text.secondary" component="p" mt={GAP_SM}>
              From the decoded Helm records. Secret values are compared by fingerprint only; Helm
              values are never read.
            </Typography>
          )}
        </Section>
      )}
      {props.childDiffs.length > 0 && (
        <Section
          title="Workload rollouts in this release (live revisions)"
          icon="mdi:rocket-launch-outline"
          count={props.childDiffs.length}
        >
          <Typography variant="caption" color="text.secondary" component="p" mb={GAP_SM}>
            Current versus previous revision of each managed workload, from its ReplicaSets or
            ControllerRevisions. These are the exact Pod template changes that rolled out, whichever
            release revision caused them.
          </Typography>
          <Box display="flex" flexDirection="column" gap={GAP_SM}>
            {props.childDiffs.map(({ release: w, comparison }) => (
              <Paper key={w.id} variant="outlined" sx={{ p: GAP_MD, borderRadius: RADIUS }}>
                <Box display="flex" gap={GAP_SM} alignItems="center" flexWrap="wrap" mb={GAP_SM}>
                  <KindIcon kind={w.object.kind} />
                  <Typography variant="body2" sx={{ fontWeight: WEIGHT_BOLD }}>
                    {w.object.kind}/{w.name}
                  </Typography>
                  <StatusChip status={w.status} />
                  <Typography variant="caption" color="text.secondary">
                    {comparison
                      ? `${comparison.from.label} → ${comparison.to.label} · ${when(
                          comparison.to.at
                        )}`
                      : w.historyNote}
                  </Typography>
                </Box>
                {comparison && comparison.template && comparison.template.length > 0 && (
                  <FieldTable changes={comparison.template} />
                )}
                {comparison && comparison.template && !comparison.template.length && (
                  <NoChange what="Pod template field" />
                )}
                {!comparison && (
                  <Typography variant="body2" color="text.secondary">
                    Only one revision recorded: nothing to compare.
                  </Typography>
                )}
              </Paper>
            ))}
          </Box>
        </Section>
      )}
    </Box>
  );
}

// ---------------------------------------------------------------------------------------------
// Resources and Pods

const MODULE_LINK: Record<string, string> = {
  Service: ROUTES.services,
  Pod: ROUTES.pods,
};

function ResourceName({ r, ns }: { r: ResourceRef; ns: string }) {
  const route = MODULE_LINK[r.kind];
  const namespace = r.namespace ?? ns;
  if (route)
    return (
      <ModuleLink route={route as typeof ROUTES.services} query={{ ns: namespace, name: r.name }}>
        {r.name}
      </ModuleLink>
    );
  return <ObjLink kind={r.kind} namespace={namespace} name={r.name} />;
}

export function ResourcesTable(props: { release: Release; pods: Pod[] }) {
  const { release } = props;
  const rows = release.resources ?? [];
  return (
    <Box display="flex" flexDirection="column" gap={GAP_LG}>
      {release.resources === null ? (
        <Unavailable
          text={`${SOURCE_LABEL[release.source]} does not record the objects it manages${
            release.source === 'helm'
              ? ' (decode the Helm record, or no object carries the meta.helm.sh annotations)'
              : ''
          }.`}
        />
      ) : (
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {['Kind', 'Name', 'Namespace', 'Sync / status', 'Health'].map(h => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={5}>No objects recorded.</TableCell>
                </TableRow>
              )}
              {rows.map(r => (
                <TableRow key={`${r.kind}/${r.namespace}/${r.name}`}>
                  <TableCell>
                    <Box display="flex" gap={GAP_XS} alignItems="center">
                      <KindIcon kind={r.kind} />
                      {r.kind}
                    </Box>
                  </TableCell>
                  <TableCell>
                    <ResourceName r={r} ns={release.targetNamespace ?? release.namespace} />
                  </TableCell>
                  <TableCell>{r.namespace ?? '—'}</TableCell>
                  <TableCell>{r.status ?? '—'}</TableCell>
                  <TableCell>
                    {r.health ? (
                      <Tooltip title={r.message ?? ''}>
                        <span>
                          <SeverityChip
                            severity={r.health === 'Healthy' ? 'ok' : 'warning'}
                            label={r.health}
                          />
                        </span>
                      </Tooltip>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      <Box>
        <Box display="flex" alignItems="center" gap={GAP_XS} mb={GAP_SM}>
          <Icon icon={kindStyle('Pod').icon} width={ICON_SM} />
          <Typography variant="subtitle2" sx={{ fontWeight: WEIGHT_BOLD }}>
            Pods of this release ({props.pods.length})
          </Typography>
        </Box>
        {!props.pods.length && (
          <Typography variant="body2" color="text.secondary">
            No running Pod belongs to the workloads of this release.
          </Typography>
        )}
        <Box display="flex" gap={GAP_SM} flexWrap="wrap">
          {props.pods.map(p => {
            const ready = p.status?.conditions?.some(
              c => c.type === 'Ready' && c.status === 'True'
            );
            return (
              <Chip
                key={`${p.metadata.namespace}/${p.metadata.name}`}
                size="small"
                variant="outlined"
                icon={
                  <Icon
                    icon="mdi:circle"
                    width={ICON_XS}
                    color={ready ? SEVERITY_COLOR.ok : SEVERITY_COLOR.warning}
                  />
                }
                label={
                  <ModuleLink
                    route={ROUTES.pods}
                    query={{ ns: p.metadata.namespace, name: p.metadata.name }}
                  >
                    {p.metadata.name}
                  </ModuleLink>
                }
              />
            );
          })}
        </Box>
      </Box>
    </Box>
  );
}
