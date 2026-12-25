import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import React, { useEffect, useState } from 'react';
import {
  DEFAULT_SETTINGS,
  LIST_REFRESH_OPTIONS,
  saveSettings,
  Settings,
  SLOW_REFRESH_OPTIONS,
  useSettings,
} from '../settings';
import { GAP_LG, MS_PER_MINUTE, MS_PER_SECOND } from './layout';

const label = (ms: number) =>
  ms < MS_PER_MINUTE ? `${ms / MS_PER_SECOND} seconds` : `${ms / MS_PER_MINUTE} minute(s)`;

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const current = useSettings();
  const [draft, setDraft] = useState<Settings>(current);
  const [racks, setRacks] = useState(current.rackLabels.join(', '));
  useEffect(() => {
    if (open) {
      setDraft(current);
      setRacks(current.rackLabels.join(', '));
    }
  }, [open, current]);

  const save = () => {
    saveSettings({
      ...draft,
      zoneLabel: draft.zoneLabel.trim() || DEFAULT_SETTINGS.zoneLabel,
      clusterDomain: draft.clusterDomain.trim() || DEFAULT_SETTINGS.clusterDomain,
      rackLabels: racks
        .split(',')
        .map(r => r.trim())
        .filter(Boolean),
    });
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Platform Engineering Toolkit settings</DialogTitle>
      <DialogContent>
        <Box display="flex" flexDirection="column" gap={GAP_LG} pt={1}>
          <TextField
            select
            label="Refresh core lists every"
            value={draft.listsMs}
            onChange={e => setDraft({ ...draft, listsMs: Number(e.target.value) })}
            helperText="Pods, Services, EndpointSlices, workloads, policies and claims"
          >
            {LIST_REFRESH_OPTIONS.map(ms => (
              <MenuItem key={ms} value={ms}>
                {label(ms)}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            label="Refresh slow lists every"
            value={draft.slowMs}
            onChange={e => setDraft({ ...draft, slowMs: Number(e.target.value) })}
            helperText="StorageClasses, CSI drivers, certificates, issuers, API discovery"
          >
            {SLOW_REFRESH_OPTIONS.map(ms => (
              <MenuItem key={ms} value={ms}>
                {label(ms)}
              </MenuItem>
            ))}
          </TextField>
          <Box>
            <FormControlLabel
              control={
                <Switch
                  checked={draft.readTlsSecrets}
                  onChange={e => setDraft({ ...draft, readTlsSecrets: e.target.checked })}
                />
              }
              label="Read TLS Secrets to show certificate expiry"
            />
            <Typography variant="caption" color="text.secondary" component="div">
              Reads kubernetes.io/tls Secrets and keeps only the public certificate (tls.crt,
              ca.crt). The private key is discarded as the response arrives: it is never stored,
              shown or logged. Turn off to use Secret metadata and cert-manager status only.
            </Typography>
          </Box>
          <Box>
            <FormControlLabel
              control={
                <Switch
                  checked={draft.readHelmReleases}
                  onChange={e => setDraft({ ...draft, readHelmReleases: e.target.checked })}
                />
              }
              label="Decode Helm release records for release details"
            />
            <Typography variant="caption" color="text.secondary" component="div">
              Reads the Helm storage Secret of the release you open to show chart, app version and
              manifest changes. Values you passed to Helm are discarded as the response arrives, and
              Secrets inside the manifests keep only key names and a fingerprint of each value. Off:
              revision numbers, status and time from labels only.
            </Typography>
          </Box>
          <TextField
            label="Cluster DNS domain"
            value={draft.clusterDomain}
            onChange={e => setDraft({ ...draft, clusterDomain: e.target.value })}
            helperText="The kubelet's --cluster-domain, used for predicted DNS names (default cluster.local)"
          />
          <TextField
            label="Zone node label"
            value={draft.zoneLabel}
            onChange={e => setDraft({ ...draft, zoneLabel: e.target.value })}
          />
          <TextField
            label="Rack node labels (first present wins)"
            value={racks}
            onChange={e => setRacks(e.target.value)}
            helperText="Comma-separated, e.g. topology.kubernetes.io/rack, rack"
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => {
            setDraft(DEFAULT_SETTINGS);
            setRacks(DEFAULT_SETTINGS.rackLabels.join(', '));
          }}
        >
          Reset to defaults
        </Button>
        <Box flex={1} />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={save}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
