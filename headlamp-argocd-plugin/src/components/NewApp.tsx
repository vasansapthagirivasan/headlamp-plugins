/**
 * New application dialog: a short form for the common case (Git directory or Helm chart), a live
 * YAML preview, and a create request that never overwrites an existing application.
 */
import { Icon } from '@iconify/react';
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
  MenuItem,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import yaml from 'js-yaml';
import { useSnackbar } from 'notistack';
import React from 'react';
import { useHistory } from 'react-router-dom';
import { buildApplication, IN_CLUSTER, NewAppInput, validateNewApp } from '../model/app';
import { ApplicationJson } from '../model/types';
import { Application, AppProject } from '../resources';
import { appURL, useApplications } from './common';

const EXAMPLE = {
  repoURL: 'https://github.com/argoproj/argocd-example-apps.git',
  path: 'guestbook',
};

export function NewAppDialog({ onClose }: { onClose: () => void }) {
  const { apps } = useApplications();
  const [projects] = AppProject.useList();
  const { enqueueSnackbar } = useSnackbar();
  const history = useHistory();
  // Argo CD watches its own namespace; reuse the one existing applications live in.
  const argoNs = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of (apps || []) as ApplicationJson[]) {
      const ns = a.metadata.namespace || 'argocd';
      counts.set(ns, (counts.get(ns) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'argocd';
  }, [apps]);

  const [kind, setKind] = React.useState<'git' | 'helm'>('git');
  const [form, setForm] = React.useState<NewAppInput>({
    name: '',
    namespace: '',
    project: 'default',
    repoURL: '',
    revision: '',
    path: '',
    chart: '',
    destServer: IN_CLUSTER,
    destNamespace: '',
    autoSync: true,
    prune: false,
    selfHeal: false,
    createNamespace: true,
    cascadeDelete: true,
  });
  const [touched, setTouched] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const input: NewAppInput = {
    ...form,
    namespace: form.namespace || argoNs,
    destNamespace: form.destNamespace || form.name,
    path: kind === 'git' ? form.path : '',
    chart: kind === 'helm' ? form.chart : '',
  };
  const errors = validateNewApp(input);
  if (kind === 'helm' && !form.chart?.trim()) errors.push('Chart name is required.');
  const manifest = buildApplication(input);
  const set = (patch: Partial<NewAppInput>) => setForm(f => ({ ...f, ...patch }));

  const create = async () => {
    setTouched(true);
    if (errors.length) return;
    setBusy(true);
    setError(null);
    try {
      await Application.apiEndpoint.post(manifest as never);
      enqueueSnackbar(`Application ${manifest.metadata.name} created`, { variant: 'success' });
      onClose();
      history.push(appURL(manifest.metadata.name, manifest.metadata.namespace));
    } catch (err) {
      const e = err as { status?: number; message?: string };
      setError(
        e.status === 409
          ? `An application named ${manifest.metadata.name} already exists in ${manifest.metadata.namespace}.`
          : e.message || String(err)
      );
    } finally {
      setBusy(false);
    }
  };

  const projectNames = (projects || []).map(p => p.metadata.name).sort();

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle>New application</DialogTitle>
      <DialogContent>
        <Box
          sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, gap: 3, mt: 1 }}
        >
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <Typography variant="subtitle2">General</Typography>
            <TextField
              size="small"
              label="Name"
              required
              value={form.name}
              onChange={e => set({ name: e.target.value })}
            />
            <Box sx={{ display: 'flex', gap: 2 }}>
              <TextField
                select
                size="small"
                label="Project"
                value={form.project}
                onChange={e => set({ project: e.target.value })}
                sx={{ flex: 1 }}
              >
                {(projectNames.length ? projectNames : ['default']).map(p => (
                  <MenuItem key={p} value={p}>
                    {p}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                size="small"
                label="Argo CD namespace"
                value={form.namespace}
                placeholder={argoNs}
                helperText={form.namespace ? ' ' : `Default: ${argoNs}`}
                InputLabelProps={{ shrink: true }}
                onChange={e => set({ namespace: e.target.value })}
                sx={{ flex: 1 }}
              />
            </Box>

            <Typography variant="subtitle2" sx={{ mt: 1 }}>
              Source
            </Typography>
            <Tabs value={kind} onChange={(_, v) => setKind(v)} sx={{ minHeight: 36 }}>
              <Tab value="git" label="Git directory" sx={{ minHeight: 36 }} />
              <Tab value="helm" label="Helm chart" sx={{ minHeight: 36 }} />
            </Tabs>
            <TextField
              size="small"
              label={kind === 'git' ? 'Repository URL' : 'Chart repository URL'}
              required
              value={form.repoURL}
              placeholder={kind === 'git' ? EXAMPLE.repoURL : 'https://charts.bitnami.com/bitnami'}
              InputLabelProps={{ shrink: true }}
              onChange={e => set({ repoURL: e.target.value })}
            />
            <Box sx={{ display: 'flex', gap: 2 }}>
              {kind === 'git' ? (
                <TextField
                  size="small"
                  label="Path"
                  value={form.path}
                  placeholder="."
                  InputLabelProps={{ shrink: true }}
                  onChange={e => set({ path: e.target.value })}
                  sx={{ flex: 1 }}
                />
              ) : (
                <TextField
                  size="small"
                  label="Chart"
                  required
                  value={form.chart}
                  onChange={e => set({ chart: e.target.value })}
                  sx={{ flex: 1 }}
                />
              )}
              <TextField
                size="small"
                label={kind === 'git' ? 'Revision' : 'Version'}
                value={form.revision}
                placeholder={kind === 'git' ? 'HEAD' : 'latest'}
                InputLabelProps={{ shrink: true }}
                onChange={e => set({ revision: e.target.value })}
                sx={{ flex: 1 }}
              />
            </Box>
            {kind === 'git' && !form.repoURL && (
              <Button
                size="small"
                sx={{ alignSelf: 'flex-start' }}
                startIcon={<Icon icon="mdi:auto-fix" />}
                onClick={() => set({ ...EXAMPLE, name: form.name || 'guestbook' })}
              >
                Use the guestbook example
              </Button>
            )}

            <Typography variant="subtitle2" sx={{ mt: 1 }}>
              Destination
            </Typography>
            <TextField
              size="small"
              label="Cluster URL"
              value={form.destServer}
              onChange={e => set({ destServer: e.target.value })}
              helperText="https://kubernetes.default.svc is the cluster Argo CD runs in."
            />
            <TextField
              size="small"
              label="Namespace"
              value={form.destNamespace}
              placeholder={form.name || 'same as name'}
              InputLabelProps={{ shrink: true }}
              helperText={form.destNamespace ? ' ' : 'Empty: same as the application name'}
              onChange={e => set({ destNamespace: e.target.value })}
            />

            <Typography variant="subtitle2" sx={{ mt: 1 }}>
              Sync
            </Typography>
            <Box>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.autoSync}
                    onChange={e => set({ autoSync: e.target.checked })}
                  />
                }
                label="Automated sync"
              />
              <FormControlLabel
                disabled={!form.autoSync}
                control={
                  <Checkbox checked={form.prune} onChange={e => set({ prune: e.target.checked })} />
                }
                label="Prune"
              />
              <FormControlLabel
                disabled={!form.autoSync}
                control={
                  <Checkbox
                    checked={form.selfHeal}
                    onChange={e => set({ selfHeal: e.target.checked })}
                  />
                }
                label="Self heal"
              />
              <FormControlLabel
                control={
                  <Checkbox
                    checked={form.createNamespace}
                    onChange={e => set({ createNamespace: e.target.checked })}
                  />
                }
                label="Create namespace"
              />
              <FormControlLabel
                control={
                  <Checkbox
                    checked={!!form.cascadeDelete}
                    onChange={e => set({ cascadeDelete: e.target.checked })}
                  />
                }
                label="Delete resources with the app"
              />
            </Box>
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>
              YAML preview
            </Typography>
            <Box
              component="pre"
              sx={{
                m: 0,
                p: 2,
                borderRadius: 1,
                fontSize: '0.78rem',
                overflow: 'auto',
                maxHeight: 520,
                bgcolor: theme =>
                  theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)',
              }}
            >
              {yaml.dump(manifest, { noRefs: true, lineWidth: 120 })}
            </Box>
          </Box>
        </Box>
        {touched && errors.length > 0 && (
          <Alert severity="warning" sx={{ mt: 2 }}>
            {errors.map(e => (
              <div key={e}>{e}</div>
            ))}
          </Alert>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          onClick={create}
          disabled={busy || (touched && errors.length > 0)}
          startIcon={busy ? <CircularProgress size={16} /> : <Icon icon="mdi:plus" />}
        >
          Create
        </Button>
      </DialogActions>
    </Dialog>
  );
}
