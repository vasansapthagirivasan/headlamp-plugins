/**
 * New application dialog: a form for the common case (Git directory or Helm chart) with
 * suggestions taken from objects the user can already read (projects, applications,
 * ApplicationSets, Headlamp's clusters and the target cluster's namespaces), the project's rules
 * checked before Create, the sync options and source parameters Argo CD offers, a live YAML
 * preview that can be edited directly, and a create request that never overwrites an existing
 * application.
 */
import { Icon } from '@iconify/react';
import { K8s, Utils } from '@kinvolk/headlamp-plugin/lib';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Autocomplete,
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
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import yaml from 'js-yaml';
import { useSnackbar } from 'notistack';
import React from 'react';
import { useHistory } from 'react-router-dom';
import { buildApplication, IN_CLUSTER, NewAppInput, validateNewApp } from '../model/app';
import { destinationCluster, KnownCluster } from '../model/destination';
import {
  clusterSuggestions,
  destinationAllowed,
  projectNamespaces,
  repoAllowed,
  repoSuggestions,
  sourceHints,
  Suggestion,
} from '../model/newapp';
import { ApplicationJson, ApplicationSetJson, AppProjectJson } from '../model/types';
import { Application, ApplicationSet, AppProject } from '../resources';
import { appURL, useApplications, warningText } from './common';

const EXAMPLE = {
  repoURL: 'https://github.com/argoproj/argocd-example-apps.git',
  path: 'guestbook',
};

/** Text field with suggestions that never forces a choice; each suggestion says where it is from. */
function SuggestField({
  label,
  value,
  onChange,
  options,
  placeholder,
  helperText,
  warning,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Suggestion[];
  placeholder?: string;
  helperText?: string;
  warning?: string;
  required?: boolean;
}) {
  return (
    <Autocomplete
      freeSolo
      size="small"
      options={options}
      inputValue={value}
      onInputChange={(_, v) => onChange(v)}
      getOptionLabel={o => (typeof o === 'string' ? o : o.value)}
      filterOptions={(opts, state) => {
        const q = state.inputValue.toLowerCase();
        return q ? opts.filter(o => o.value.toLowerCase().includes(q)) : opts;
      }}
      renderOption={(props, o) => (
        <li {...props} key={`${o.value}|${o.from}`}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ wordBreak: 'break-all' }}>
              {o.value}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {o.from}
            </Typography>
          </Box>
        </li>
      )}
      renderInput={params => (
        <TextField
          {...params}
          label={label}
          required={required}
          placeholder={placeholder}
          InputLabelProps={{ ...params.InputLabelProps, shrink: true }}
          helperText={warning || helperText || ' '}
          FormHelperTextProps={{ sx: warning ? { color: warningText } : undefined }}
        />
      )}
    />
  );
}

/** Namespaces of a Headlamp cluster, when the user may list them (else none, silently). */
function NamespaceSource({
  cluster,
  onData,
}: {
  cluster: string;
  onData: (names: string[]) => void;
}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cls = (K8s.ResourceClasses as Record<string, any>).Namespace;
  const [items] = cls.useList({ cluster });
  const key = (items || []).map((n: { metadata: { name: string } }) => n.metadata.name).join(',');
  React.useEffect(() => {
    onData(key ? key.split(',') : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
}

const lines = (s: string) => s.split('\n');

export function NewAppDialog({ onClose }: { onClose: () => void }) {
  const { apps } = useApplications();
  const [projects] = AppProject.useList();
  const [appSets] = ApplicationSet.useList();
  const clustersConf = K8s.useClustersConf();
  const { enqueueSnackbar } = useSnackbar();
  const history = useHistory();
  const allApps = (apps || []) as ApplicationJson[];
  // Argo CD watches its own namespace; reuse the one existing applications live in.
  const argoNs = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of allApps) {
      const ns = a.metadata.namespace || 'argocd';
      counts.set(ns, (counts.get(ns) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'argocd';
  }, [allApps]);

  const [kind, setKind] = React.useState<'git' | 'helm'>('git');
  const [destMode, setDestMode] = React.useState<'server' | 'name'>('server');
  const [form, setForm] = React.useState<NewAppInput>({
    name: '',
    namespace: '',
    project: 'default',
    repoURL: '',
    revision: '',
    path: '',
    chart: '',
    destServer: IN_CLUSTER,
    destName: '',
    destNamespace: '',
    // Like Argo CD's own form: manual sync and no extras until asked for.
    autoSync: false,
    prune: false,
    selfHeal: false,
    createNamespace: false,
    cascadeDelete: false,
    prunePropagationPolicy: '',
  });
  const [text, setText] = React.useState({ valueFiles: '', parameters: '', images: '' });
  const [yamlMode, setYamlMode] = React.useState(false);
  const [yamlText, setYamlText] = React.useState('');
  // Namespaces read from a cluster, kept with the cluster they came from.
  const [nsOptions, setNsOptions] = React.useState<{ cluster: string; list: string[] }>({
    cluster: '',
    list: [],
  });
  const [touched, setTouched] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (patch: Partial<NewAppInput>) => setForm(f => ({ ...f, ...patch }));

  const input: NewAppInput = {
    ...form,
    namespace: form.namespace || argoNs,
    destNamespace: form.destNamespace || form.name,
    destName: destMode === 'name' ? form.destName : '',
    path: kind === 'git' ? form.path : '',
    chart: kind === 'helm' ? form.chart : '',
    helmValueFiles: lines(text.valueFiles),
    helmParameters: lines(text.parameters),
    kustomizeImages: kind === 'git' ? lines(text.images) : [],
  };
  const errors = validateNewApp(input);
  const nameError = form.name.trim() ? errors.find(e => e.startsWith('Name ')) : undefined;
  if (kind === 'helm' && !form.chart?.trim()) errors.push('Chart name is required.');
  if (destMode === 'name' && !form.destName?.trim()) errors.push('Cluster name is required.');
  const manifest = buildApplication(input);

  // ----- Suggestions and project rules -----
  const projectList = (projects || []).map(p => p.jsonData as AppProjectJson);
  const project = projectList.find(p => p.metadata.name === form.project);
  const repos = repoSuggestions(
    project,
    allApps,
    (appSets || []).map(s => s.jsonData as ApplicationSetJson)
  );
  const known = React.useMemo<KnownCluster[]>(
    () =>
      Object.values(clustersConf || {}).map(c => ({
        name: c.name,
        server: typeof c.server === 'string' ? c.server : undefined,
      })),
    [clustersConf]
  );
  const clusters = clusterSuggestions(project, allApps, known);
  const clusterOptions: Suggestion[] = clusters
    .filter(c => (destMode === 'name' ? !!c.name : !!c.server))
    .map(c => ({ value: (destMode === 'name' ? c.name : c.server) || '', from: c.from }));
  const hints = sourceHints(allApps, form.repoURL);
  const dest =
    destMode === 'name'
      ? { name: form.destName?.trim(), namespace: input.destNamespace }
      : { server: form.destServer.trim() || IN_CLUSTER, namespace: input.destNamespace };
  const target = destinationCluster(dest, Utils.getCluster() || '', known).cluster;
  const namespaceOptions: Suggestion[] = [
    ...projectNamespaces(project, dest).map(n => ({
      value: n,
      from: `project ${form.project}`,
    })),
    ...allApps
      .filter(a => {
        const d = a.spec?.destination;
        return destMode === 'name' ? d?.name === dest.name : d?.server === dest.server;
      })
      .map(a => ({ value: a.spec?.destination?.namespace || '', from: `app ${a.metadata.name}` })),
    ...(target && nsOptions.cluster === target ? nsOptions.list : []).map(n => ({
      value: n,
      from: `cluster ${target}`,
    })),
  ].filter((s, i, all) => s.value && all.findIndex(o => o.value === s.value) === i);
  const repoWarning =
    form.repoURL.trim() && project && !repoAllowed(project, form.repoURL)
      ? `Project ${form.project} does not allow this repository.`
      : undefined;
  const destWarning =
    project &&
    (dest.server || dest.name) &&
    input.destNamespace &&
    !destinationAllowed(project, dest)
      ? `Project ${form.project} does not allow this destination and namespace.`
      : undefined;

  const startYaml = () => {
    setYamlText(yaml.dump(manifest, { noRefs: true, lineWidth: 120 }));
    setYamlMode(true);
  };

  const create = async () => {
    setTouched(true);
    let body: ApplicationJson & { apiVersion?: string; kind?: string } = manifest;
    if (yamlMode) {
      try {
        body = yaml.load(yamlText) as typeof body;
      } catch (err) {
        setError(`The YAML does not parse: ${(err as Error).message}`);
        return;
      }
      if (body?.kind !== 'Application' || !body?.metadata?.name) {
        setError('The YAML must be one Application with a metadata.name.');
        return;
      }
      body.metadata.namespace = body.metadata.namespace || argoNs;
    } else if (errors.length) return;
    setBusy(true);
    setError(null);
    try {
      await Application.apiEndpoint.post(body as never);
      enqueueSnackbar(`Application ${body.metadata.name} created`, { variant: 'success' });
      onClose();
      history.push(appURL(body.metadata.name, body.metadata.namespace));
    } catch (err) {
      const e = err as { status?: number; message?: string };
      setError(
        e.status === 409
          ? `An application named ${body.metadata.name} already exists in ${body.metadata.namespace}.`
          : e.message || String(err)
      );
    } finally {
      setBusy(false);
    }
  };

  const projectNames = projectList.map(p => p.metadata.name).sort();
  const check = (label: string, key: keyof NewAppInput, disabled = false) => (
    <FormControlLabel
      disabled={disabled}
      control={
        <Checkbox
          size="small"
          checked={!!form[key]}
          onChange={e => set({ [key]: e.target.checked } as Partial<NewAppInput>)}
        />
      }
      label={label}
    />
  );

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center' }}>
        <Box sx={{ flex: 1 }}>New application</Box>
        {yamlMode ? (
          <Button size="small" onClick={() => setYamlMode(false)}>
            Back to the form (discards YAML edits)
          </Button>
        ) : (
          <Button size="small" startIcon={<Icon icon="mdi:code-braces" />} onClick={startYaml}>
            Edit as YAML
          </Button>
        )}
      </DialogTitle>
      <DialogContent>
        {target && (
          <NamespaceSource
            key={target}
            cluster={target}
            onData={list => setNsOptions({ cluster: target, list })}
          />
        )}
        {yamlMode ? (
          <TextField
            multiline
            fullWidth
            minRows={22}
            value={yamlText}
            onChange={e => setYamlText(e.target.value)}
            inputProps={{
              spellCheck: false,
              style: { fontFamily: 'monospace', fontSize: '0.8rem' },
              'aria-label': 'Application YAML',
            }}
            sx={{ mt: 1 }}
          />
        ) : (
          <Box
            sx={{
              display: 'grid',
              gridTemplateColumns: { xs: '1fr', md: '3fr 2fr' },
              gap: 3,
              mt: 1,
            }}
          >
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
              <Typography variant="subtitle2">General</Typography>
              <TextField
                size="small"
                label="Name"
                required
                value={form.name}
                onChange={e => set({ name: e.target.value })}
                // Say it while typing, not only after Create.
                error={!!nameError}
                helperText={nameError}
              />
              <Box sx={{ display: 'flex', gap: 2 }}>
                <TextField
                  select
                  size="small"
                  label="Project"
                  value={form.project}
                  onChange={e => set({ project: e.target.value })}
                  helperText={project?.spec?.description || ' '}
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

              <Typography variant="subtitle2">Source</Typography>
              <Tabs value={kind} onChange={(_, v) => setKind(v)} sx={{ minHeight: 36 }}>
                <Tab value="git" label="Git directory" sx={{ minHeight: 36 }} />
                <Tab value="helm" label="Helm chart" sx={{ minHeight: 36 }} />
              </Tabs>
              <SuggestField
                label={kind === 'git' ? 'Repository URL' : 'Chart repository URL'}
                required
                value={form.repoURL}
                onChange={v => set({ repoURL: v })}
                options={repos}
                placeholder={
                  kind === 'git' ? EXAMPLE.repoURL : 'https://charts.bitnami.com/bitnami'
                }
                warning={repoWarning}
                helperText={repos.length ? 'Suggestions come from your project and apps.' : ' '}
              />
              <Box sx={{ display: 'flex', gap: 2 }}>
                <Box sx={{ flex: 1 }}>
                  {kind === 'git' ? (
                    <SuggestField
                      label="Path"
                      value={form.path || ''}
                      onChange={v => set({ path: v })}
                      options={hints.paths}
                      placeholder="."
                    />
                  ) : (
                    <SuggestField
                      label="Chart"
                      required
                      value={form.chart || ''}
                      onChange={v => set({ chart: v })}
                      options={hints.charts}
                    />
                  )}
                </Box>
                <Box sx={{ flex: 1 }}>
                  <SuggestField
                    label={kind === 'git' ? 'Revision' : 'Version'}
                    value={form.revision}
                    onChange={v => set({ revision: v })}
                    options={hints.revisions}
                    placeholder={kind === 'git' ? 'HEAD' : 'latest'}
                  />
                </Box>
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

              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <Typography variant="subtitle2" sx={{ flex: 1 }}>
                  Destination
                </Typography>
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={destMode}
                  onChange={(_, v) => v && setDestMode(v)}
                >
                  <ToggleButton value="server">By URL</ToggleButton>
                  <ToggleButton value="name">By name</ToggleButton>
                </ToggleButtonGroup>
              </Box>
              <SuggestField
                label={
                  destMode === 'name' ? 'Cluster name (as registered in Argo CD)' : 'Cluster URL'
                }
                value={(destMode === 'name' ? form.destName : form.destServer) || ''}
                onChange={v => set(destMode === 'name' ? { destName: v } : { destServer: v })}
                options={clusterOptions}
                helperText={
                  target
                    ? `Matches Headlamp cluster ${target}.`
                    : 'Argo CD only deploys to clusters registered in it.'
                }
              />
              <SuggestField
                label="Namespace"
                value={form.destNamespace}
                onChange={v => set({ destNamespace: v })}
                options={namespaceOptions}
                placeholder={form.name || 'same as name'}
                helperText={form.destNamespace ? ' ' : 'Empty: same as the application name'}
                warning={destWarning}
              />

              <Typography variant="subtitle2">Sync</Typography>
              <Box>
                {check('Automated sync', 'autoSync')}
                {check('Prune', 'prune', !form.autoSync)}
                {check('Self heal', 'selfHeal', !form.autoSync)}
                {check('Create namespace', 'createNamespace')}
                {check('Delete resources with the app', 'cascadeDelete')}
              </Box>
              <Accordion disableGutters variant="outlined">
                <AccordionSummary expandIcon={<Icon icon="mdi:chevron-down" />}>
                  <Typography variant="body2">More sync options</Typography>
                </AccordionSummary>
                <AccordionDetails>
                  <Box sx={{ display: 'grid', gridTemplateColumns: { sm: '1fr 1fr' } }}>
                    {check('Server-side apply', 'serverSideApply')}
                    {check('Prune last', 'pruneLast')}
                    {check('Replace', 'replace')}
                    {check('Apply out-of-sync only', 'applyOutOfSyncOnly')}
                    {check('Respect ignore differences', 'respectIgnoreDifferences')}
                    {check('Skip schema validation', 'skipSchemaValidation')}
                  </Box>
                  <Box sx={{ display: 'flex', gap: 2, mt: 1.5 }}>
                    <TextField
                      select
                      size="small"
                      label="Prune propagation"
                      value={form.prunePropagationPolicy || ''}
                      onChange={e =>
                        set({
                          prunePropagationPolicy: e.target
                            .value as NewAppInput['prunePropagationPolicy'],
                        })
                      }
                      sx={{ flex: 1 }}
                    >
                      <MenuItem value="">Default (foreground)</MenuItem>
                      <MenuItem value="foreground">foreground</MenuItem>
                      <MenuItem value="background">background</MenuItem>
                      <MenuItem value="orphan">orphan</MenuItem>
                    </TextField>
                    <TextField
                      size="small"
                      type="number"
                      label="Retry failed syncs"
                      value={form.retryLimit ?? ''}
                      placeholder="0 = no retry"
                      InputLabelProps={{ shrink: true }}
                      inputProps={{ min: 0, max: 20 }}
                      onChange={e =>
                        set({ retryLimit: e.target.value ? Number(e.target.value) : undefined })
                      }
                      sx={{ flex: 1 }}
                    />
                  </Box>
                </AccordionDetails>
              </Accordion>
              <Accordion disableGutters variant="outlined">
                <AccordionSummary expandIcon={<Icon icon="mdi:chevron-down" />}>
                  <Typography variant="body2">Source parameters (Helm, Kustomize)</Typography>
                </AccordionSummary>
                <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                  <TextField
                    size="small"
                    label="Helm release name"
                    value={form.helmReleaseName || ''}
                    onChange={e => set({ helmReleaseName: e.target.value })}
                  />
                  <TextField
                    size="small"
                    multiline
                    minRows={2}
                    label="Helm value files (one per line)"
                    value={text.valueFiles}
                    onChange={e => setText(t => ({ ...t, valueFiles: e.target.value }))}
                  />
                  <TextField
                    size="small"
                    multiline
                    minRows={2}
                    label="Helm parameters (name=value, one per line)"
                    value={text.parameters}
                    onChange={e => setText(t => ({ ...t, parameters: e.target.value }))}
                  />
                  {kind === 'git' && (
                    <>
                      <TextField
                        size="small"
                        label="Kustomize name prefix"
                        value={form.kustomizeNamePrefix || ''}
                        onChange={e => set({ kustomizeNamePrefix: e.target.value })}
                      />
                      <TextField
                        size="small"
                        multiline
                        minRows={2}
                        label="Kustomize images (nginx=nginx:1.27, one per line)"
                        value={text.images}
                        onChange={e => setText(t => ({ ...t, images: e.target.value }))}
                      />
                      {check('Directory: include sub-directories', 'directoryRecurse')}
                    </>
                  )}
                </AccordionDetails>
              </Accordion>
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
                  maxHeight: 640,
                  bgcolor: theme =>
                    theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)',
                }}
              >
                {yaml.dump(manifest, { noRefs: true, lineWidth: 120 })}
              </Box>
            </Box>
          </Box>
        )}
        {!yamlMode && touched && errors.length > 0 && (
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
          disabled={busy || (!yamlMode && touched && errors.length > 0)}
          startIcon={busy ? <CircularProgress size={16} /> : <Icon icon="mdi:plus" />}
        >
          Create
        </Button>
      </DialogActions>
    </Dialog>
  );
}
