/**
 * Applications as a compact table: name, health and why, sync, pods, destination, source and
 * last change, one or two short lines each. Sources in full, images, commits, sync policy,
 * labels and usage open in a row below. Sortable by name, health, sync and last change; paged.
 */
import { Icon } from '@iconify/react';
import {
  alpha,
  Box,
  Chip,
  Collapse,
  IconButton,
  Link as MuiLink,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TableSortLabel,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { appKey, HEALTH_ORDER, healthOf, syncOf } from '../model/app';
import { lastChange } from '../model/display';
import { ApplicationJson } from '../model/types';
import { Application } from '../resources';
import { AppActionsMenu } from './Actions';
import {
  AppFacts,
  DestinationCell,
  FavoriteButton,
  LastChangeCell,
  PodReadiness,
  SourceCell,
  WhyLine,
} from './AppCells';
import { appURL, errorText, HEALTH, HealthBadge, SyncBadge } from './common';
import { LiveState } from './LiveApps';

type SortKey = 'name' | 'health' | 'sync' | 'change';

const SORT_VALUE: Record<SortKey, (a: ApplicationJson) => string | number> = {
  name: a => a.metadata.name,
  health: a => HEALTH_ORDER.indexOf(healthOf(a)),
  sync: a => syncOf(a),
  change: a => lastChange(a)?.at || '',
};

/** Columns that give way first on narrow screens. */
const FROM_LG = { display: { xs: 'none', lg: 'table-cell' } };
const FROM_MD = { display: { xs: 'none', md: 'table-cell' } };

interface Column {
  key: string;
  label: string;
  width: number | string;
  sort?: SortKey;
  sx?: object;
}

const PAGE_SIZES = [25, 50, 100];

export function AppTable({
  items,
  liveOf,
  liveOn,
  fleetOn,
  favorites,
  onFavorite,
}: {
  items: Application[];
  liveOf: (app: ApplicationJson) => LiveState;
  liveOn: boolean;
  /** Applications of several Argo CD instances: name the cluster each one lives on. */
  fleetOn: boolean;
  favorites: Set<string>;
  onFavorite: (key: string) => void;
}) {
  const theme = useTheme();
  const [sort, setSort] = React.useState<{ key: SortKey; desc: boolean } | null>(null);
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  const [page, setPage] = React.useState(0);
  const [pageSize, setPageSize] = React.useState(PAGE_SIZES[0]);

  const columns: Column[] = [
    { key: 'ctl', label: '', width: 76 },
    { key: 'name', label: 'Application', width: '22%', sort: 'name' },
    { key: 'health', label: 'Health', width: '20%', sort: 'health' },
    { key: 'sync', label: 'Sync', width: 118, sort: 'sync' },
    ...(liveOn ? [{ key: 'pods', label: 'Pods', width: 176 }] : []),
    { key: 'dest', label: 'Cluster / namespace', width: 150 },
    { key: 'source', label: 'Source', width: '18%', sx: FROM_LG },
    { key: 'change', label: 'Last change', width: 116, sort: 'change' as SortKey, sx: FROM_MD },
    { key: 'menu', label: '', width: 52 },
  ];

  const sorted = React.useMemo(() => {
    if (!sort) return items;
    const value = SORT_VALUE[sort.key];
    const dir = sort.desc ? -1 : 1;
    return [...items].sort((a, b) => {
      const x = value(a.jsonData as ApplicationJson);
      const y = value(b.jsonData as ApplicationJson);
      return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
  }, [items, sort]);
  const lastPage = Math.max(0, Math.ceil(sorted.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  const rows = sorted.slice(current * pageSize, (current + 1) * pageSize);

  const toggleOpen = (key: string) =>
    setOpen(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const sortBy = (key: SortKey) =>
    setSort(s => (s?.key === key ? { key, desc: !s.desc } : { key, desc: false }));

  return (
    <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
      <TableContainer>
        <Table size="small" sx={{ tableLayout: 'fixed', minWidth: liveOn ? 980 : 820 }}>
          <TableHead>
            <TableRow>
              {columns.map(c => (
                <TableCell
                  key={c.key}
                  sx={{
                    width: c.width,
                    fontWeight: 600,
                    fontSize: '0.8rem',
                    color: 'text.secondary',
                    whiteSpace: 'nowrap',
                    py: 1,
                    pr: 2,
                    ...c.sx,
                  }}
                  sortDirection={sort?.key === c.sort ? (sort?.desc ? 'desc' : 'asc') : false}
                >
                  {c.sort ? (
                    <TableSortLabel
                      active={sort?.key === c.sort}
                      direction={sort?.key === c.sort && sort.desc ? 'desc' : 'asc'}
                      onClick={() => sortBy(c.sort!)}
                    >
                      {c.label}
                    </TableSortLabel>
                  ) : (
                    c.label
                  )}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={columns.length} sx={{ py: 4, textAlign: 'center' }}>
                  <Typography variant="body2" color="text.secondary">
                    No application matches the filters.
                  </Typography>
                </TableCell>
              </TableRow>
            )}
            {rows.map(item => {
              const app = item.jsonData as ApplicationJson;
              const key = appKey(app);
              const isOpen = open.has(key);
              const live = liveOf(app);
              const health = healthOf(app);
              const op = app.status?.operationState;
              const cell = {
                verticalAlign: 'middle',
                py: 0.75,
                borderBottom: isOpen ? 0 : undefined,
              };
              return (
                <React.Fragment key={app.metadata.uid || key}>
                  <TableRow hover sx={{ height: 56 }}>
                    <TableCell
                      sx={{
                        ...cell,
                        pl: 0.5,
                        pr: 0,
                        boxShadow: `inset 3px 0 0 ${HEALTH[health].color}`,
                      }}
                    >
                      <Box sx={{ display: 'flex', alignItems: 'center' }}>
                        <IconButton
                          size="small"
                          aria-label={isOpen ? 'Hide details' : 'Show details'}
                          aria-expanded={isOpen}
                          onClick={() => toggleOpen(key)}
                        >
                          <Icon icon={isOpen ? 'mdi:chevron-down' : 'mdi:chevron-right'} />
                        </IconButton>
                        <FavoriteButton on={favorites.has(key)} onToggle={() => onFavorite(key)} />
                      </Box>
                    </TableCell>
                    <TableCell sx={cell}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                        <MuiLink
                          component={RouterLink}
                          to={appURL(app.metadata.name, app.metadata.namespace, item.cluster)}
                          title={app.metadata.name}
                          // The name tells apps apart (…-nginx-conf, …-79 / …-he): wrap it, never cut it.
                          sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}
                        >
                          {app.metadata.name}
                        </MuiLink>
                        {app.spec?.project && app.spec.project !== 'default' && (
                          <Tooltip title="Project">
                            <Chip
                              size="small"
                              variant="outlined"
                              label={app.spec.project}
                              sx={{ height: 18, fontSize: '0.68rem', flexShrink: 0 }}
                            />
                          </Tooltip>
                        )}
                      </Box>
                      {fleetOn && (
                        <Typography variant="caption" color="text.secondary" noWrap component="div">
                          Argo CD in {item.cluster}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell sx={cell}>
                      <HealthBadge status={health} message={app.status?.health?.message} />
                      <WhyLine app={app} live={live} max={1} />
                    </TableCell>
                    <TableCell sx={cell}>
                      <SyncBadge status={syncOf(app)} />
                      {op?.phase === 'Running' && (
                        <Typography variant="caption" sx={{ display: 'block', color: 'info.main' }}>
                          Syncing…
                        </Typography>
                      )}
                      {(op?.phase === 'Failed' || op?.phase === 'Error') && (
                        <Typography variant="caption" sx={{ display: 'block', color: errorText }}>
                          Sync failed
                        </Typography>
                      )}
                    </TableCell>
                    {liveOn && (
                      <TableCell sx={cell}>
                        <PodReadiness live={live} barWidth={48} />
                      </TableCell>
                    )}
                    <TableCell sx={cell}>
                      <DestinationCell app={app} />
                    </TableCell>
                    <TableCell sx={{ ...cell, ...FROM_LG }}>
                      <SourceCell app={app} />
                    </TableCell>
                    <TableCell sx={{ ...cell, ...FROM_MD }}>
                      <LastChangeCell app={app} compact />
                    </TableCell>
                    <TableCell sx={{ ...cell, px: 0.5 }} align="right">
                      <AppActionsMenu item={item} />
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell
                      colSpan={columns.length}
                      sx={{
                        py: 0,
                        borderBottom: isOpen ? undefined : 0,
                        bgcolor: isOpen
                          ? alpha(
                              theme.palette.text.primary,
                              theme.palette.mode === 'dark' ? 0.03 : 0.02
                            )
                          : undefined,
                      }}
                    >
                      <Collapse in={isOpen} unmountOnExit>
                        <Box sx={{ py: 1.5, pl: 6.5, pr: 2 }}>
                          <AppFacts app={app} live={live} columns={2} />
                        </Box>
                      </Collapse>
                    </TableCell>
                  </TableRow>
                </React.Fragment>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {sorted.length > PAGE_SIZES[0] && (
        <TablePagination
          component="div"
          count={sorted.length}
          page={current}
          rowsPerPage={pageSize}
          rowsPerPageOptions={PAGE_SIZES}
          onPageChange={(_, p) => setPage(p)}
          onRowsPerPageChange={e => {
            setPageSize(parseInt(e.target.value, 10));
            setPage(0);
          }}
        />
      )}
    </Paper>
  );
}
