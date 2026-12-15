/**
 * The Release inventory's fields in the plugin settings panel.
 */
import { Alert, Box, TextField, Typography } from '@mui/material';
import React from 'react';
import { Settings } from '../settings';
import { DEFAULT_CLIENT_TEXT, DEFAULT_INSTANCE_TEXT, fieldsOf } from './settings';

const RULES_PLACEHOLDER = `One rule per line, the first match wins:
Web shop = chart:web-shop ; client = values:global.client ; instance = values:instanceId
Message queue = chart:mq-* ; client = label:tenant ; version = app`;

export function InventorySettings({ value, set }: { value: Settings; set: (p: Settings) => void }) {
  const { errors } = fieldsOf(value);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      <Box>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
          Release inventory
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          For the HelmRelease objects listed on the Release inventory page. Without rules, a
          release's software is its chart name, its client is read from the <code>client</code> or{' '}
          <code>tenant</code> label, and its instance is the release name.
        </Typography>
      </Box>
      <TextField
        label="Release inventory: software rules"
        multiline
        minRows={3}
        value={value.inventoryRules || ''}
        onChange={e => set({ inventoryRules: e.target.value })}
        placeholder={RULES_PLACEHOLDER}
        InputLabelProps={{ shrink: true }}
        InputProps={{ sx: { fontFamily: 'monospace', fontSize: '0.85rem' } }}
        helperText={
          <>
            Match by <code>chart:&lt;name&gt;</code> (a trailing * matches a prefix),{' '}
            <code>label:&lt;key&gt;[=&lt;value&gt;]</code>,{' '}
            <code>annotation:&lt;key&gt;[=&lt;value&gt;]</code>, <code>name:&lt;regex&gt;</code> or{' '}
            <code>*</code>. Options: <code>client</code> and <code>instance</code> (field
            references, below) and <code>version = chart | app | image</code>.
          </>
        }
      />
      <TextField
        label="Release inventory: client from"
        value={value.inventoryClientFrom || ''}
        onChange={e => set({ inventoryClientFrom: e.target.value })}
        placeholder={DEFAULT_CLIENT_TEXT}
        InputLabelProps={{ shrink: true }}
        helperText={
          <>
            Comma-separated, the first non-empty wins: <code>label:&lt;key&gt;</code>,{' '}
            <code>annotation:&lt;key&gt;</code>, <code>values:&lt;dotted path&gt;</code> (the
            release's inline values only), <code>name</code>, <code>namespace</code>,{' '}
            <code>chart</code>. Empty: {DEFAULT_CLIENT_TEXT}.
          </>
        }
      />
      <TextField
        label="Release inventory: instance from"
        value={value.inventoryInstanceFrom || ''}
        onChange={e => set({ inventoryInstanceFrom: e.target.value })}
        placeholder={DEFAULT_INSTANCE_TEXT}
        InputLabelProps={{ shrink: true }}
        helperText={`The same references as the client. Empty: ${DEFAULT_INSTANCE_TEXT} (the release name).`}
      />
      {errors.length ? (
        <Alert severity="warning">
          These parts are ignored:
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {errors.map(e => (
              <li key={e}>{e}</li>
            ))}
          </Box>
        </Alert>
      ) : null}
    </Box>
  );
}
