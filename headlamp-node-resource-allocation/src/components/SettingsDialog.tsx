import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import React, { useEffect, useState } from 'react';
import {
  DEFAULT_SETTINGS,
  getSettings,
  KubeletStatsMode,
  LIST_REFRESH_OPTIONS,
  POD_METRICS_REFRESH_OPTIONS,
  PromMode,
  saveSettings,
  Settings,
  STORAGE_REFRESH_OPTIONS,
} from '../settings';

const SECOND = 1000;
const MINUTE = 60_000;
const PORT_FIELD_WIDTH = 90;
const label = (ms: number) => (ms < MINUTE ? `${ms / SECOND} s` : `${ms / MINUTE} min`);

/** Per-browser settings: refresh cadence and the optional metrics-history endpoint. */
export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [draft, setDraft] = useState<Settings>(getSettings());
  useEffect(() => {
    if (open) setDraft(getSettings());
  }, [open]);
  const setProm = (k: keyof Settings['prom'], v: string) =>
    setDraft({ ...draft, prom: { ...draft.prom, [k]: v } });

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Node Resource Allocation settings</DialogTitle>
      <DialogContent>
        <Stack spacing={2} mt={1}>
          <Typography variant="subtitle2">Refresh</Typography>
          <TextField
            select
            size="small"
            label="Nodes, pods and node metrics"
            value={draft.listsMs}
            onChange={e => setDraft({ ...draft, listsMs: Number(e.target.value) })}
          >
            {LIST_REFRESH_OPTIONS.map(ms => (
              <MenuItem key={ms} value={ms}>
                every {label(ms)}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Per-pod usage (PodMetrics), controllers, HPAs, PDBs"
            value={draft.podMetricsMs}
            onChange={e =>
              setDraft({
                ...draft,
                podMetricsMs: Number(e.target.value),
                objectsMs: Number(e.target.value),
              })
            }
            helperText="The heaviest lists on large clusters. Polling pauses while the tab is hidden."
          >
            {POD_METRICS_REFRESH_OPTIONS.map(ms => (
              <MenuItem key={ms} value={ms}>
                every {label(ms)}
              </MenuItem>
            ))}
          </TextField>

          <Typography variant="subtitle2">Storage stats (optional)</Typography>
          <Typography variant="caption" color="text.secondary">
            Ephemeral-storage usage and node disk space come from the kubelet Summary API, read with
            your own permissions (needs get on nodes/proxy). Without it, ephemeral requests and
            limits are still shown and usage reads N/A.
          </Typography>
          <Stack direction="row" spacing={1}>
            <TextField
              select
              size="small"
              label="Kubelet stats"
              value={draft.kubeletStats}
              onChange={e =>
                setDraft({ ...draft, kubeletStats: e.target.value as KubeletStatsMode })
              }
              sx={{ flex: 1 }}
            >
              <MenuItem value="auto">Read when permitted</MenuItem>
              <MenuItem value="off">Off</MenuItem>
            </TextField>
            <TextField
              select
              size="small"
              label="Refresh"
              value={draft.storageMs}
              disabled={draft.kubeletStats === 'off'}
              onChange={e => setDraft({ ...draft, storageMs: Number(e.target.value) })}
              sx={{ flex: 1 }}
            >
              {STORAGE_REFRESH_OPTIONS.map(ms => (
                <MenuItem key={ms} value={ms}>
                  every {label(ms)}
                </MenuItem>
              ))}
            </TextField>
          </Stack>

          <Typography variant="subtitle2">Metrics history (optional)</Typography>
          <Typography variant="caption" color="text.secondary">
            Prometheus or VictoriaMetrics, reached through the Kubernetes service proxy with your
            own permissions (needs get on services/proxy). Used only by Trends and Right-Sizing;
            every other page works without it.
          </Typography>
          <TextField
            select
            size="small"
            label="Source"
            value={draft.promMode}
            onChange={e => setDraft({ ...draft, promMode: e.target.value as PromMode })}
          >
            <MenuItem value="auto">Detect automatically</MenuItem>
            <MenuItem value="manual">This service</MenuItem>
            <MenuItem value="off">Off</MenuItem>
          </TextField>
          {draft.promMode === 'manual' && (
            <Stack direction="row" spacing={1}>
              <TextField
                size="small"
                label="Namespace"
                value={draft.prom.namespace}
                onChange={e => setProm('namespace', e.target.value)}
              />
              <TextField
                size="small"
                label="Service"
                value={draft.prom.service}
                onChange={e => setProm('service', e.target.value)}
              />
              <TextField
                size="small"
                label="Port"
                value={draft.prom.port}
                onChange={e => setProm('port', e.target.value)}
                sx={{ maxWidth: PORT_FIELD_WIDTH }}
              />
              <TextField
                size="small"
                label="Path prefix"
                placeholder="/select/0/prometheus"
                value={draft.prom.prefix}
                onChange={e => setProm('prefix', e.target.value)}
              />
            </Stack>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setDraft(DEFAULT_SETTINGS)}>Defaults</Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          onClick={() => {
            saveSettings(draft);
            onClose();
          }}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
