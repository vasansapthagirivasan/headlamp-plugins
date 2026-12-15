/**
 * Application actions. Everything goes through the Kubernetes API with the signed-in user's
 * permissions, exactly like `argocd` does when it talks to the CRDs: a sync writes the
 * `operation` field, a refresh sets the refresh annotation.
 */
import { Icon } from '@iconify/react';
import { Router } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormGroup,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Radio,
  RadioGroup,
  TextField,
  Typography,
} from '@mui/material';
import { useSnackbar } from 'notistack';
import React from 'react';
import { useHistory } from 'react-router-dom';
import {
  autoSyncPatch,
  deletionFinalizers,
  isAutoSync,
  isOperationRunning,
  refreshPatch,
  RESOURCES_FINALIZER,
  shortRevision,
  sourceLabel,
  sourcesOf,
  syncPatch,
  terminatePatch,
} from '../model/app';
import { ApplicationJson, HistoryEntry } from '../model/types';
import { Application, ROUTES } from '../resources';
import {
  KindChip,
  SyncBadge,
  SyncWindowNote,
  Toggle,
  useAppPermission,
  useSyncWindows,
} from './common';

function errorText(err: unknown): string {
  const e = err as { message?: string } | null;
  return e?.message || String(err);
}

export function useRun() {
  const { enqueueSnackbar } = useSnackbar();
  return React.useCallback(
    async (fn: () => Promise<unknown>, ok: string) => {
      try {
        await fn();
        enqueueSnackbar(ok, { variant: 'success' });
        return true;
      } catch (err) {
        enqueueSnackbar(errorText(err), { variant: 'error' });
        return false;
      }
    },
    [enqueueSnackbar]
  );
}

// ----- Confirmation -----

/** A yes/no dialog for one action; the action runs once, then the dialog closes. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  color = 'primary',
  onConfirm,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  color?: 'primary' | 'warning' | 'error';
  onConfirm: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>{children}</DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="contained"
          color={color}
          disabled={busy}
          startIcon={busy ? <CircularProgress size={16} /> : undefined}
          onClick={async () => {
            setBusy(true);
            const ok = await onConfirm();
            setBusy(false);
            if (ok) onClose();
          }}
        >
          {confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ----- Rollback -----

/**
 * Syncs an application to a history entry: its revision(s) and the source(s) it was deployed
 * from, as Argo CD's rollback does. Needs automated sync off, or Argo CD returns to the target
 * revision right away.
 */
export function RollbackDialog({
  item,
  entry,
  onClose,
}: {
  item: Application;
  entry: HistoryEntry;
  onClose: () => void;
}) {
  const app = item.jsonData as ApplicationJson;
  const run = useRun();
  const [prune, setPrune] = React.useState(false);
  const sources = entry.sources?.length ? entry.sources : entry.source ? [entry.source] : [];
  const multi = (entry.revisions?.length || 0) > 0;
  const syncOptions = app.spec?.syncPolicy?.syncOptions;
  return (
    <ConfirmDialog
      title={`Roll back ${app.metadata.name} to deployment ${entry.id}`}
      confirmLabel="Roll back"
      color="warning"
      onClose={onClose}
      onConfirm={() =>
        run(
          () =>
            item.patch(
              syncPatch(
                multi
                  ? { revisions: entry.revisions, sources, prune, syncOptions }
                  : { revision: entry.revision, source: sources[0], prune, syncOptions }
              ) as never
            ),
          `Rolling back ${app.metadata.name} to deployment ${entry.id}`
        )
      }
    >
      <Typography variant="body2" sx={{ mb: 1.5 }}>
        Argo CD syncs the application to what deployment {entry.id} used:
      </Typography>
      {sources.map((s, i) => (
        <Box key={i} sx={{ mb: 1, fontFamily: 'monospace', fontSize: '0.8rem' }}>
          {sourceLabel(s)} @{' '}
          {shortRevision((multi ? entry.revisions?.[i] : entry.revision) || s.targetRevision)}
        </Box>
      ))}
      {isAutoSync(app) && (
        <Alert severity="warning" sx={{ my: 1.5 }}>
          Automated sync is on, so Argo CD would return to the target revision right away. Turn it
          off first.
        </Alert>
      )}
      <FormControlLabel
        control={<Checkbox checked={prune} onChange={e => setPrune(e.target.checked)} />}
        label="Prune resources that the older revision does not have"
      />
      <Typography variant="caption" color="text.secondary" display="block">
        The application spec is not changed; the next sync with automated sync on, or a manual sync,
        goes back to the target revision.
      </Typography>
    </ConfirmDialog>
  );
}

// ----- Sync -----

const resKey = (r: { group?: string; kind?: string; namespace?: string; name?: string }) =>
  `${r.group || ''}/${r.kind}/${r.namespace || ''}/${r.name}`;

export function SyncDialog({
  item,
  onClose,
  revision: initialRevision,
}: {
  item: Application;
  onClose: () => void;
  /** Pre-filled revision (sync to a history entry). */
  revision?: string;
}) {
  const app = item.jsonData as ApplicationJson;
  const run = useRun();
  const resources = (app.status?.resources || []).filter(r => !r.hook);
  const [revision, setRevision] = React.useState(initialRevision || '');
  const [prune, setPrune] = React.useState(false);
  const [dryRun, setDryRun] = React.useState(false);
  const [force, setForce] = React.useState(false);
  const [applyOnly, setApplyOnly] = React.useState(false);
  // Unticked resources, by identity: the list refreshes while the dialog is open, so positions
  // shift, and a resource that appears meanwhile is included like the rest.
  const [excluded, setExcluded] = React.useState<Set<string>>(() => new Set());
  const [busy, setBusy] = React.useState(false);
  const multiSource = sourcesOf(app.spec).length > 1;
  const running = isOperationRunning(app);
  const windows = useSyncWindows(item);
  const chosen = resources.filter(r => !excluded.has(resKey(r)));
  const all = chosen.length === resources.length;

  const toggle = (k: string) =>
    setExcluded(prev => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const start = async () => {
    setBusy(true);
    const ok = await run(
      () =>
        item.patch(
          syncPatch({
            revision: revision.trim() || undefined,
            prune,
            dryRun,
            force,
            applyOnly,
            resources: all ? undefined : chosen,
            syncOptions: app.spec?.syncPolicy?.syncOptions,
          })
        ),
      `Sync of ${app.metadata.name} started`
    );
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>Sync {app.metadata.name}</DialogTitle>
      <DialogContent>
        <SyncWindowNote state={windows} />
        {running && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            An operation is already running for this application.
          </Alert>
        )}
        {!multiSource && (
          <TextField
            fullWidth
            size="small"
            label="Revision"
            value={revision}
            onChange={e => setRevision(e.target.value)}
            placeholder={sourcesOf(app.spec)[0]?.targetRevision || 'HEAD'}
            InputLabelProps={{ shrink: true }}
            helperText="Branch, tag or commit. Empty uses the application's target revision."
            sx={{ mt: 1, mb: 2 }}
          />
        )}
        <FormGroup row sx={{ mb: 1 }}>
          <FormControlLabel
            control={<Checkbox checked={prune} onChange={e => setPrune(e.target.checked)} />}
            label="Prune"
          />
          <FormControlLabel
            control={<Checkbox checked={dryRun} onChange={e => setDryRun(e.target.checked)} />}
            label="Dry run"
          />
          <FormControlLabel
            control={
              <Checkbox checked={applyOnly} onChange={e => setApplyOnly(e.target.checked)} />
            }
            label="Apply only (skip hooks)"
          />
          <FormControlLabel
            control={<Checkbox checked={force} onChange={e => setForce(e.target.checked)} />}
            label="Force"
          />
        </FormGroup>
        {resources.length > 0 && (
          <>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Typography variant="subtitle2">
                Resources ({chosen.length}/{resources.length})
              </Typography>
              <Box>
                <Button size="small" onClick={() => setExcluded(new Set())}>
                  All
                </Button>
                <Button
                  size="small"
                  onClick={() =>
                    setExcluded(
                      new Set(resources.filter(r => r.status !== 'OutOfSync').map(resKey))
                    )
                  }
                >
                  Out of sync
                </Button>
                <Button size="small" onClick={() => setExcluded(new Set(resources.map(resKey)))}>
                  None
                </Button>
              </Box>
            </Box>
            <Box
              sx={{
                maxHeight: 260,
                overflow: 'auto',
                border: 1,
                borderColor: 'divider',
                borderRadius: 1,
              }}
            >
              {resources.map(r => (
                <Box key={resKey(r)} sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1 }}>
                  <Checkbox
                    size="small"
                    checked={!excluded.has(resKey(r))}
                    onChange={() => toggle(resKey(r))}
                    inputProps={{ 'aria-label': `${r.kind} ${r.name}` }}
                  />
                  <KindChip kind={r.kind || '?'} />
                  <Typography variant="body2" sx={{ flex: 1 }} noWrap>
                    {r.namespace ? `${r.namespace}/` : ''}
                    {r.name}
                  </Typography>
                  <SyncBadge status={r.status} iconOnly />
                </Box>
              ))}
            </Box>
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          onClick={start}
          disabled={
            busy ||
            running ||
            !!windows?.manualBlocked ||
            (resources.length > 0 && chosen.length === 0)
          }
          startIcon={busy ? <CircularProgress size={16} /> : <Icon icon="mdi:sync" />}
        >
          Synchronize
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ----- Auto-sync -----

function AutoSyncDialog({ item, onClose }: { item: Application; onClose: () => void }) {
  const app = item.jsonData as ApplicationJson;
  const run = useRun();
  const current = app.spec?.syncPolicy?.automated;
  const [on, setOn] = React.useState(!!current);
  const [prune, setPrune] = React.useState(!!current?.prune);
  const [selfHeal, setSelfHeal] = React.useState(!!current?.selfHeal);
  const [busy, setBusy] = React.useState(false);
  const save = async () => {
    setBusy(true);
    const ok = await run(
      () => item.patch(autoSyncPatch(on, { prune, selfHeal })),
      `Sync policy of ${app.metadata.name} updated`
    );
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Sync policy</DialogTitle>
      <DialogContent>
        {owningSet(app) && (
          <Alert severity="info" sx={{ mb: 2 }}>
            This application is generated by the ApplicationSet {owningSet(app)}, which may revert
            this change.
          </Alert>
        )}
        <FormGroup>
          <FormControlLabel
            control={<Toggle checked={on} onChange={e => setOn(e.target.checked)} />}
            label="Automated sync"
          />
          <FormControlLabel
            disabled={!on}
            control={<Checkbox checked={prune} onChange={e => setPrune(e.target.checked)} />}
            label="Prune resources removed from Git"
          />
          <FormControlLabel
            disabled={!on}
            control={<Checkbox checked={selfHeal} onChange={e => setSelfHeal(e.target.checked)} />}
            label="Self heal (revert manual changes)"
          />
        </FormGroup>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function owningSet(app: ApplicationJson) {
  return (app.metadata.ownerReferences || []).find(o => o.kind === 'ApplicationSet')?.name;
}

// ----- Delete -----

function DeleteDialog({ item, onClose }: { item: Application; onClose: () => void }) {
  const app = item.jsonData as ApplicationJson;
  const run = useRun();
  const history = useHistory();
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const hasFinalizer = (app.metadata.finalizers || []).some(f => f.startsWith(RESOURCES_FINALIZER));
  // Default to what the application is already set up for.
  const [cascade, setCascade] = React.useState(hasFinalizer);
  const del = async () => {
    setBusy(true);
    const ok = await run(async () => {
      const wanted = deletionFinalizers(app.metadata.finalizers, cascade);
      // The resources finalizer decides whether Argo CD deletes what it deployed.
      if (JSON.stringify(wanted) !== JSON.stringify(app.metadata.finalizers || [])) {
        await item.patch({ metadata: { finalizers: wanted } });
      }
      await item.delete();
    }, `Deletion of ${app.metadata.name} requested`);
    setBusy(false);
    if (ok) {
      onClose();
      history.push(Router.createRouteURL(ROUTES.apps));
    }
  };
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Delete {app.metadata.name}?</DialogTitle>
      <DialogContent>
        <RadioGroup
          value={cascade ? 'cascade' : 'orphan'}
          onChange={e => setCascade(e.target.value === 'cascade')}
        >
          <FormControlLabel
            value="cascade"
            control={<Radio />}
            label={
              <Box>
                <Typography variant="body2" fontWeight={600}>
                  Delete the application and its resources
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Argo CD deletes every resource it deployed, then the Application (cascading).
                </Typography>
              </Box>
            }
            sx={{ mb: 1, alignItems: 'flex-start', '& .MuiRadio-root': { pt: 0.25 } }}
          />
          <FormControlLabel
            value="orphan"
            control={<Radio />}
            label={
              <Box>
                <Typography variant="body2" fontWeight={600}>
                  Delete only the application
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  The deployed resources stay in the cluster, no longer managed by Argo CD.
                </Typography>
              </Box>
            }
            sx={{ mb: 2, alignItems: 'flex-start', '& .MuiRadio-root': { pt: 0.25 } }}
          />
        </RadioGroup>
        {owningSet(app) && (
          <Alert severity="info" sx={{ mb: 2 }}>
            The ApplicationSet {owningSet(app)} will recreate this application.
          </Alert>
        )}
        <TextField
          fullWidth
          size="small"
          label={`Type "${app.metadata.name}" to confirm`}
          value={typed}
          onChange={e => setTyped(e.target.value)}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          color="error"
          variant="contained"
          onClick={del}
          disabled={busy || typed !== app.metadata.name}
        >
          Delete
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ----- Toolbar -----

type DialogKind = 'sync' | 'policy' | 'delete' | null;

/**
 * One ⋮ button with the application's actions, for table rows where buttons would take more
 * room than the data. Hidden when the user may do none of them.
 */
export function AppActionsMenu({ item }: { item: Application }) {
  const app = item.jsonData as ApplicationJson;
  const run = useRun();
  const [dialog, setDialog] = React.useState<DialogKind>(null);
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const canPatch = useAppPermission(item, 'patch');
  const canDelete = useAppPermission(item, 'delete');
  const name = app.metadata.name;
  if (!canPatch && !canDelete) return null;
  const pick = (f: () => void) => () => {
    setAnchor(null);
    f();
  };
  const refresh = (type: 'normal' | 'hard') =>
    run(
      () => item.patch(refreshPatch(type)),
      `${type === 'hard' ? 'Hard refresh' : 'Refresh'} of ${name} requested`
    );
  return (
    <Box onClick={e => e.stopPropagation()}>
      <IconButton
        size="small"
        aria-label={`Actions for ${name}`}
        onClick={e => setAnchor(e.currentTarget)}
      >
        <Icon icon="mdi:dots-vertical" />
      </IconButton>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {canPatch && (
          <MenuItem onClick={pick(() => setDialog('sync'))}>
            <ListItemIcon>
              <Icon icon="mdi:sync" />
            </ListItemIcon>
            <ListItemText primary="Sync…" />
          </MenuItem>
        )}
        {canPatch && (
          <MenuItem onClick={pick(() => refresh('normal'))}>
            <ListItemIcon>
              <Icon icon="mdi:refresh" />
            </ListItemIcon>
            <ListItemText primary="Refresh" secondary="Compare with Git again" />
          </MenuItem>
        )}
        {canPatch && (
          <MenuItem onClick={pick(() => refresh('hard'))}>
            <ListItemIcon>
              <Icon icon="mdi:refresh-circle" />
            </ListItemIcon>
            <ListItemText primary="Hard refresh" secondary="Also regenerate manifests" />
          </MenuItem>
        )}
        {canPatch && (
          <MenuItem onClick={pick(() => setDialog('policy'))}>
            <ListItemIcon>
              <Icon icon="mdi:cog-sync-outline" />
            </ListItemIcon>
            <ListItemText primary={`Auto-sync: ${isAutoSync(app) ? 'on' : 'off'}…`} />
          </MenuItem>
        )}
        {canDelete && (
          <MenuItem onClick={pick(() => setDialog('delete'))} sx={{ color: 'error.main' }}>
            <ListItemIcon sx={{ color: 'error.main' }}>
              <Icon icon="mdi:delete-outline" />
            </ListItemIcon>
            <ListItemText primary="Delete…" />
          </MenuItem>
        )}
      </Menu>
      {dialog === 'sync' && <SyncDialog item={item} onClose={() => setDialog(null)} />}
      {dialog === 'policy' && <AutoSyncDialog item={item} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && <DeleteDialog item={item} onClose={() => setDialog(null)} />}
    </Box>
  );
}

export function AppActions({ item, compact }: { item: Application; compact?: boolean }) {
  const app = item.jsonData as ApplicationJson;
  const run = useRun();
  const [dialog, setDialog] = React.useState<DialogKind>(null);
  const [refreshAnchor, setRefreshAnchor] = React.useState<HTMLElement | null>(null);
  const name = app.metadata.name;
  const running = app.status?.operationState?.phase === 'Running';
  const canPatch = useAppPermission(item, 'patch');
  const canDelete = useAppPermission(item, 'delete');
  const size = compact ? 'small' : 'medium';

  const refresh = async (type: 'normal' | 'hard') => {
    setRefreshAnchor(null);
    await run(
      () => item.patch(refreshPatch(type)),
      `${type === 'hard' ? 'Hard refresh' : 'Refresh'} of ${name} requested`
    );
  };

  return (
    <>
      <Box
        sx={{ display: 'inline-flex', gap: 1, flexWrap: 'wrap' }}
        onClick={e => e.stopPropagation()}
      >
        {canPatch && (
          <>
            <Button
              size={size}
              variant="contained"
              startIcon={<Icon icon="mdi:sync" />}
              onClick={() => setDialog('sync')}
            >
              Sync
            </Button>
            <Button
              size={size}
              variant="outlined"
              startIcon={<Icon icon="mdi:refresh" />}
              onClick={e => setRefreshAnchor(e.currentTarget)}
            >
              Refresh
            </Button>
            <Menu
              anchorEl={refreshAnchor}
              open={!!refreshAnchor}
              onClose={() => setRefreshAnchor(null)}
            >
              <MenuItem onClick={() => refresh('normal')}>
                <ListItemIcon>
                  <Icon icon="mdi:refresh" />
                </ListItemIcon>
                <ListItemText primary="Refresh" secondary="Compare with Git again" />
              </MenuItem>
              <MenuItem onClick={() => refresh('hard')}>
                <ListItemIcon>
                  <Icon icon="mdi:refresh-circle" />
                </ListItemIcon>
                <ListItemText
                  primary="Hard refresh"
                  secondary="Also regenerate manifests (no cache)"
                />
              </MenuItem>
            </Menu>
          </>
        )}
        {!compact && (
          <>
            {canPatch && (
              <Button
                variant="outlined"
                startIcon={<Icon icon="mdi:cog-sync-outline" />}
                onClick={() => setDialog('policy')}
              >
                Auto-sync: {isAutoSync(app) ? 'on' : 'off'}
              </Button>
            )}
            {running && canPatch && (
              <Button
                variant="outlined"
                color="warning"
                startIcon={<Icon icon="mdi:stop-circle-outline" />}
                onClick={() =>
                  run(() => item.patch(terminatePatch()), `Terminating the operation of ${name}`)
                }
              >
                Terminate
              </Button>
            )}
            {canDelete && (
              <Button
                variant="outlined"
                color="error"
                startIcon={<Icon icon="mdi:delete-outline" />}
                onClick={() => setDialog('delete')}
              >
                Delete
              </Button>
            )}
          </>
        )}
      </Box>
      {dialog === 'sync' && <SyncDialog item={item} onClose={() => setDialog(null)} />}
      {dialog === 'policy' && <AutoSyncDialog item={item} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && <DeleteDialog item={item} onClose={() => setDialog(null)} />}
    </>
  );
}
