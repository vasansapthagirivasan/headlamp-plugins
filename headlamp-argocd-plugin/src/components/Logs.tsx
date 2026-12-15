/**
 * Pod log viewer: container picker, tail size, follow, previous (crashed) container, search with
 * highlighting, wrap and download. Streams through Headlamp's own Pod.getLogs, so it uses the
 * user's permissions (pods/log) and Headlamp's proxy.
 */
import { Icon } from '@iconify/react';
import { K8s } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import React from 'react';
import { containerNotStarted } from '../model/tree';
import { PodJson } from '../model/types';
import { Toggle, useTargetCluster } from './common';

const TAILS = [100, 500, 1000, 5000];

function containersOf(pod: PodJson): string[] {
  const spec = pod.spec as
    | { containers?: Array<{ name: string }>; initContainers?: Array<{ name: string }> }
    | undefined;
  return [...(spec?.containers || []), ...(spec?.initContainers || [])].map(c => c.name);
}

function highlight(line: string, q: string): React.ReactNode {
  if (!q) return line;
  const i = line.toLowerCase().indexOf(q.toLowerCase());
  if (i === -1) return line;
  return (
    <>
      {line.slice(0, i)}
      <mark>{line.slice(i, i + q.length)}</mark>
      {line.slice(i + q.length)}
    </>
  );
}

export function LogsDialog({ pod, onClose }: { pod: PodJson; onClose: () => void }) {
  const cluster = useTargetCluster();
  const containers = containersOf(pod);
  const crashed = (pod.status?.containerStatuses || []).find(c => (c.restartCount || 0) > 0)?.name;
  const [container, setContainer] = React.useState(crashed || containers[0] || '');
  const [tail, setTail] = React.useState(500);
  const [follow, setFollow] = React.useState(true);
  const [previous, setPrevious] = React.useState(false);
  const [wrap, setWrap] = React.useState(true);
  const [search, setSearch] = React.useState('');
  const [onlyMatches, setOnlyMatches] = React.useState(false);
  const [lines, setLines] = React.useState<string[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const box = React.useRef<HTMLDivElement>(null);
  // Following: stay at the newest line until the reader scrolls up. `own` remembers where the
  // viewer itself scrolled to, so the scroll event that follows (which arrives after more lines
  // may have been added) is not mistaken for the reader scrolling away.
  const stick = React.useRef(true);
  const own = React.useRef<number | null>(null);
  const toBottom = React.useCallback(() => {
    const el = box.current;
    if (!el || !stick.current) return;
    el.scrollTop = el.scrollHeight;
    own.current = el.scrollTop;
  }, []);

  // A container that never ran has no logs; asking for them only ends in a broken stream.
  const notStarted = previous ? undefined : containerNotStarted(pod, container);

  React.useEffect(() => {
    if (!container || notStarted) return;
    setLines(null);
    setError(null);
    let cancel: (() => void) | undefined;
    try {
      // Headlamp's resource classes are heterogeneous; only construction and getLogs are used.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const PodClass = (K8s.ResourceClasses as Record<string, any>).Pod;
      const obj = new PodClass({ kind: 'Pod', apiVersion: 'v1', ...pod }, cluster || undefined);
      cancel = obj.getLogs(
        container,
        (result: { logs: string[] } | string[]) => {
          const logs = Array.isArray(result) ? result : result.logs;
          setLines(logs.join('').split('\n'));
        },
        {
          tailLines: tail,
          showPrevious: previous,
          follow: follow && !previous,
          showTimestamps: false,
          onReconnectStop: () => setError('The log stream stopped. Reopen to reconnect.'),
        }
      );
    } catch (err) {
      setError((err as Error).message || String(err));
    }
    return () => cancel?.();
  }, [
    cluster,
    pod.metadata.name,
    pod.metadata.namespace,
    container,
    tail,
    previous,
    follow,
    notStarted,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useLayoutEffect(toBottom, [lines, error, toBottom]);
  // A message above the log, or a resized dialog, changes the box's height.
  React.useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(toBottom);
    ro.observe(el);
    return () => ro.disconnect();
  }, [toBottom]);

  const shown = React.useMemo(() => {
    const all = lines || [];
    if (!search || !onlyMatches) return all;
    const q = search.toLowerCase();
    return all.filter(l => l.toLowerCase().includes(q));
  }, [lines, search, onlyMatches]);

  const download = () => {
    const blob = new Blob([(lines || []).join('\n')], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${pod.metadata.name}-${container}.log`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xl" PaperProps={{ sx: { height: '85vh' } }}>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, pb: 1 }}>
        <Icon icon="mdi:text-box-outline" />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" noWrap>
            Logs · {pod.metadata.name}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {pod.metadata.namespace}
          </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose}>
          <Icon icon="mdi:close" />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center', pt: 1 }}>
          <TextField
            select
            size="small"
            label="Container"
            value={container}
            onChange={e => setContainer(e.target.value)}
            sx={{ minWidth: 180 }}
          >
            {containers.map(c => (
              <MenuItem key={c} value={c}>
                {c}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Lines"
            value={tail}
            onChange={e => setTail(Number(e.target.value))}
            sx={{ width: 110 }}
          >
            {TAILS.map(t => (
              <MenuItem key={t} value={t}>
                {t}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            size="small"
            placeholder="Search"
            value={search}
            onChange={e => setSearch(e.target.value)}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <Icon icon="mdi:magnify" />
                </InputAdornment>
              ),
            }}
          />
          <FormControlLabel
            control={
              <Toggle
                size="small"
                checked={onlyMatches}
                onChange={e => setOnlyMatches(e.target.checked)}
              />
            }
            label="Only matches"
          />
          <FormControlLabel
            control={
              <Toggle size="small" checked={follow} onChange={e => setFollow(e.target.checked)} />
            }
            label="Follow"
            disabled={previous}
          />
          <Tooltip title="Logs of the previous run of the container, e.g. before a crash">
            <FormControlLabel
              control={
                <Toggle
                  size="small"
                  checked={previous}
                  onChange={e => setPrevious(e.target.checked)}
                />
              }
              label="Previous"
            />
          </Tooltip>
          <FormControlLabel
            control={
              <Toggle size="small" checked={wrap} onChange={e => setWrap(e.target.checked)} />
            }
            label="Wrap"
          />
          <Box sx={{ flex: 1 }} />
          <Button
            size="small"
            startIcon={<Icon icon="mdi:download" />}
            onClick={download}
            disabled={!lines}
          >
            Download
          </Button>
        </Box>
        {notStarted ? (
          <Alert severity="info">
            Container <strong>{container}</strong> has not started yet ({notStarted}), so it has no
            logs. The pod's events say why.
          </Alert>
        ) : (
          error && <Alert severity="warning">{error}</Alert>
        )}
        <Box
          ref={box}
          onScroll={() => {
            const el = box.current;
            if (!el) return;
            if (own.current !== null && Math.abs(el.scrollTop - own.current) < 2) {
              own.current = null;
              return;
            }
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          sx={{
            flex: 1,
            overflow: 'auto',
            bgcolor: '#0d1117',
            color: '#d1d7e0',
            borderRadius: 1,
            p: 1.5,
            fontFamily: 'monospace',
            fontSize: '0.8rem',
            lineHeight: 1.45,
            whiteSpace: wrap ? 'pre-wrap' : 'pre',
            wordBreak: wrap ? 'break-all' : 'normal',
            '& mark': { bgcolor: '#f4c030', color: '#000' },
          }}
        >
          {lines === null && !error && !notStarted && <span>Loading logs…</span>}
          {lines !== null && shown.length === 0 && (
            <span style={{ opacity: 0.6 }}>
              {search && onlyMatches ? 'No matching lines.' : 'No logs.'}
            </span>
          )}
          {shown.map((l, i) => (
            <div key={i}>{highlight(l, search)}</div>
          ))}
        </Box>
      </DialogContent>
    </Dialog>
  );
}
