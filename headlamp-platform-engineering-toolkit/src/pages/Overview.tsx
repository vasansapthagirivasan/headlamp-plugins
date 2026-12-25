import { Icon } from '@iconify/react';
import { Router } from '@kinvolk/headlamp-plugin/lib';
import {
  alpha,
  Box,
  ButtonBase,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Typography,
} from '@mui/material';
import React, { useMemo } from 'react';
import { useHistory } from 'react-router-dom';
import { useSnapshot } from '../api/useSnapshot';
import {
  CARD_MIN,
  GAP_MD,
  GAP_SM,
  GAP_XS,
  ICON_LG,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  RADIUS,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { SEVERITY_COLOR } from '../components/palette';
import {
  EmptyState,
  PageHeader,
  Panel,
  SeverityChip,
  SeverityIcon,
  StatTile,
  TileGrid,
} from '../components/ui';
import { viewCertificates, viewIssuers, viewTlsSecrets } from '../model/certs';
import { exposureSummary } from '../model/exposure';
import { bySeverity, Finding, Severity, worst } from '../model/findings';
import { brokenReferences, buildGraph } from '../model/graph';
import { intentRows } from '../model/intent';
import { buildReleases, SOURCE_LABEL, stats } from '../model/release/releases';
import { isTerminal, serviceIndex, viewService } from '../model/services';
import { SnapshotKey } from '../model/snapshot';
import { missingClaims, viewPvcs } from '../model/storage';
import { nodeInfos, placements } from '../model/topology';
import { NAV, RouteName, ROUTES } from '../resources';
import { useSettings } from '../settings';

const KEYS: SnapshotKey[] = [
  'argoApplications',
  'fluxHelmReleases',
  'fluxKustomizations',
  'gitRepositories',
  'controllerRevisions',
  'pods',
  'services',
  'endpointSlices',
  'nodes',
  'namespaces',
  'configMaps',
  'secrets',
  'tlsSecrets',
  'serviceAccounts',
  'pvcs',
  'pvs',
  'storageClasses',
  'deployments',
  'replicaSets',
  'statefulSets',
  'daemonSets',
  'jobs',
  'cronJobs',
  'hpas',
  'pdbs',
  'ingresses',
  'ingressClasses',
  'networkPolicies',
  'gateways',
  'gatewayClasses',
  'httpRoutes',
  'grpcRoutes',
  'certificates',
  'issuers',
  'clusterIssuers',
  'events',
];
const TOP_FINDINGS = 25;
const CARD_ICON_BOX = 36;
const SOFT = 0.1;
const SEVERITY_W = 110;
const MODULE_W = 170;

interface ModuleStatus {
  severity: Severity;
  line: string;
  findings: Array<Finding & { route: RouteName }>;
}

function ModuleCard({ route, status }: { route: RouteName; status?: ModuleStatus }) {
  const history = useHistory();
  const m = NAV.find(n => n.route === route);
  if (!m) return null;
  return (
    <ButtonBase
      onClick={() => history.push(Router.createRouteURL(route))}
      sx={{ textAlign: 'left', borderRadius: RADIUS, display: 'block' }}
      aria-label={`Open ${m.label}`}
    >
      <Paper
        variant="outlined"
        sx={{
          p: GAP_MD,
          borderRadius: RADIUS,
          height: '100%',
          borderTop: `3px solid ${m.accent}`,
          '&:hover': { bgcolor: alpha(m.accent, SOFT) },
        }}
      >
        <Box display="flex" alignItems="center" gap={GAP_SM}>
          <Box
            width={CARD_ICON_BOX}
            height={CARD_ICON_BOX}
            borderRadius={RADIUS}
            display="flex"
            alignItems="center"
            justifyContent="center"
            bgcolor={alpha(m.accent, SOFT)}
            color={m.accent}
          >
            <Icon icon={m.icon} width={ICON_LG} />
          </Box>
          <Typography variant="subtitle1" sx={{ fontWeight: WEIGHT_BOLD, flex: 1 }}>
            {m.label}
          </Typography>
          {status && <SeverityIcon severity={status.severity} />}
          <Icon icon="mdi:chevron-right" width={ICON_SM} />
        </Box>
        <Typography variant="body2" color="text.secondary" mt={GAP_XS}>
          {m.summary}
        </Typography>
        {status && (
          <Typography
            variant="caption"
            component="div"
            mt={GAP_XS}
            sx={{ fontWeight: WEIGHT_BOLD }}
            color={SEVERITY_COLOR[status.severity]}
          >
            {status.line}
          </Typography>
        )}
      </Paper>
    </ButtonBase>
  );
}

export function Overview() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const settings = useSettings();
  const history = useHistory();

  const statuses = useMemo(() => {
    const out: Partial<Record<RouteName, ModuleStatus>> = {};
    const tag = (route: RouteName, f: Finding[]) => f.map(x => ({ ...x, route }));
    const live = (s.pods ?? []).filter(p => !isTerminal(p));
    const crash = live.filter(p =>
      [...(p.status?.containerStatuses ?? []), ...(p.status?.initContainerStatuses ?? [])].some(c =>
        [
          'CrashLoopBackOff',
          'ImagePullBackOff',
          'ErrImagePull',
          'CreateContainerConfigError',
        ].includes(c.state?.waiting?.reason ?? '')
      )
    );
    const podF: Finding[] = crash.map(p => ({
      severity: 'error',
      text: `Pod ${p.metadata.namespace}/${p.metadata.name}: ${[
        ...(p.status?.containerStatuses ?? []),
        ...(p.status?.initContainerStatuses ?? []),
      ]
        .map(c => c.state?.waiting?.reason)
        .find(Boolean)}.`,
    }));
    out[ROUTES.pods] = {
      severity: worst(podF),
      line: `${live.length} pods · ${crash.length} failing to start or crash-looping`,
      findings: tag(ROUTES.pods, podF),
    };

    const idx = serviceIndex(s);
    const svcs = (s.services ?? []).map(x => viewService(x, idx));
    const svcF = svcs
      .filter(v => v.health !== 'ok')
      .flatMap(v =>
        v.findings
          .filter(f => f.severity !== 'info')
          .map(f => ({ ...f, text: `Service ${v.namespace}/${v.name}: ${f.text}` }))
      );
    out[ROUTES.services] = {
      severity: worst(svcF),
      line: `${svcs.length} Services · ${svcs.filter(v => v.health === 'error').length} broken`,
      findings: tag(ROUTES.services, svcF),
    };

    const exp = exposureSummary(s.pods, s.services);
    const unprotected = [...new Set(live.map(p => p.metadata.namespace))].filter(
      ns => !(s.networkPolicies ?? []).some(np => np.metadata.namespace === ns)
    );
    const netF: Finding[] = [...exp.findings];
    out[ROUTES.network] = {
      severity: worst(netF),
      line: `${(s.ingresses ?? []).length} Ingress · ${(s.gateways ?? []).length} Gateways · ${
        unprotected.length
      } namespace(s) without policies`,
      findings: tag(ROUTES.network, netF),
    };

    const g = buildGraph(s);
    const broken = brokenReferences(g).filter(b => b.severity === 'error');
    out[ROUTES.dependencies] = {
      severity: worst(broken),
      line: `${g.nodes.size.toLocaleString()} objects · ${broken.length} broken reference(s)`,
      findings: tag(ROUTES.dependencies, broken),
    };

    const intents = intentRows(s);
    const intentF = intents
      .filter(r => r.severity === 'error' || r.status === 'drifted')
      .map(r => ({
        severity: r.severity === 'ok' ? ('warning' as const) : r.severity,
        text: `${r.kind} ${r.namespace}/${r.name}: ${
          [...r.findings].sort(bySeverity)[0]?.text ?? r.status
        }`,
      }));
    out[ROUTES.intent] = {
      severity: worst(intentF),
      line: `${intents.filter(r => r.status === 'in-sync' || r.status === 'completed').length} of ${
        intents.length
      } workloads in sync`,
      findings: tag(ROUTES.intent, intentF),
    };

    const pvcs = viewPvcs(s);
    const missing = missingClaims(s);
    const stF: Finding[] = [
      ...pvcs
        .filter(p => p.severity === 'error' || p.severity === 'warning')
        .map(p => ({
          severity: p.severity,
          text: `PVC ${p.namespace}/${p.name}: ${p.findings[0]?.text}`,
        })),
      ...missing.map(m => ({
        severity: 'error' as const,
        text: `PVC ${m.namespace}/${m.claim} is mounted but does not exist.`,
      })),
    ];
    out[ROUTES.storage] = {
      severity: worst(stF),
      line: `${pvcs.length} claims · ${pvcs.filter(p => p.phase === 'Pending').length} pending`,
      findings: tag(ROUTES.storage, stF),
    };

    const tls = viewTlsSecrets(s);
    const cm = viewCertificates(s, viewIssuers(s));
    const certF: Finding[] = [
      ...tls
        .filter(t => t.severity === 'error' || t.severity === 'warning')
        .map(t => ({
          severity: t.severity,
          text: `Secret ${t.namespace}/${t.name}: ${[...t.findings].sort(bySeverity)[0]?.text}`,
        })),
      ...cm
        .filter(c => c.severity === 'error')
        .map(c => ({
          severity: c.severity,
          text: `Certificate ${c.namespace}/${c.name}: ${c.findings[0]?.text}`,
        })),
    ];
    out[ROUTES.certificates] = {
      severity: worst(certF),
      line: `${tls.length} TLS Secrets · ${cm.length} Certificates`,
      findings: tag(ROUTES.certificates, certF),
    };

    const nodes = nodeInfos(s, settings.zoneLabel, settings.rackLabels);
    const places = placements(s, nodes, settings.zoneLabel);
    const topoF = places
      .filter(p => p.severity === 'error' || p.severity === 'warning')
      .map(p => ({
        severity: p.severity,
        text: `${p.ref.kind} ${p.ref.namespace}/${p.ref.name}: ${p.findings[0]?.text}`,
      }));
    const rel = buildReleases(s).releases;
    const relStats = stats(rel);
    const RELEASE_SEVERITY: Partial<Record<string, Severity>> = {
      failed: 'error',
      degraded: 'warning',
    };
    const relF: Finding[] = rel
      .filter(r => RELEASE_SEVERITY[r.status])
      .map(r => ({
        severity: RELEASE_SEVERITY[r.status]!,
        text: `${SOURCE_LABEL[r.source]} ${r.namespace}/${r.name}: ${r.status}${
          r.statusMessage ? ` (${r.statusMessage})` : ''
        }.`,
      }));
    out[ROUTES.releases] = {
      severity: worst(relF),
      line: `${relStats.total} releases · ${relStats.changed24h} changed in 24h · ${relStats.byStatus.failed} failed`,
      findings: tag(ROUTES.releases, relF),
    };
    out[ROUTES.topology] = {
      severity: worst(topoF),
      line: `${nodes.length} nodes · ${new Set(nodes.map(n => n.zone)).size} zone(s) · ${
        places.filter(p => p.pods.length > 1 && p.nodesUsed.length === 1).length
      } single-node workloads`,
      findings: tag(ROUTES.topology, topoF),
    };
    return out;
  }, [s, settings.zoneLabel, settings.rackLabels]);

  const all = Object.values(statuses)
    .flatMap(x => x?.findings ?? [])
    .sort(bySeverity);
  const errors = all.filter(f => f.severity === 'error').length;
  const warnings = all.filter(f => f.severity === 'warning').length;
  const live = (s.pods ?? []).filter(p => !isTerminal(p)).length;

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader
        route={ROUTES.overview}
        state={state}
        subtitle="A unified, read-only toolkit for Kubernetes platform, application and network relationships"
      />
      <TileGrid>
        <StatTile
          icon="mdi:cube-outline"
          label="Pods"
          value={live.toLocaleString()}
          sub={`${(s.nodes ?? []).length} nodes · ${(s.namespaces ?? []).length} namespaces`}
          accent={NAV[1].accent}
        />
        <StatTile
          icon="mdi:lan"
          label="Services"
          value={(s.services ?? []).length}
          sub={`${(s.endpointSlices ?? []).length} EndpointSlices`}
          accent={NAV[2].accent}
        />
        <StatTile
          icon="mdi:alert-octagon-outline"
          label="Critical findings"
          value={errors}
          sub="across all modules"
          severity={errors ? 'error' : 'ok'}
        />
        <StatTile
          icon="mdi:alert-outline"
          label="Warnings"
          value={warnings}
          sub="across all modules"
          severity={warnings ? 'warning' : 'ok'}
        />
        <StatTile
          icon="mdi:shield-key-outline"
          label="Unreadable lists"
          value={
            state.problems.filter(p => p.status === 'forbidden' || p.status === 'error').length
          }
          sub="RBAC or API errors (see banner)"
          severity={state.problems.some(p => p.status === 'forbidden') ? 'info' : 'ok'}
        />
      </TileGrid>
      <Box
        display="grid"
        gap={GAP_MD}
        gridTemplateColumns={`repeat(auto-fill, minmax(${CARD_MIN}px, 1fr))`}
        mb={SECTION_GAP}
      >
        {NAV.slice(1).map(n => (
          <ModuleCard key={n.route} route={n.route} status={statuses[n.route]} />
        ))}
      </Box>
      <Panel
        title={`Top findings (${all.length})`}
        icon="mdi:format-list-bulleted-type"
        subtitle="Click a finding to open its module"
      >
        {!all.length ? (
          <EmptyState icon="mdi:check-decagram-outline" title="No findings">
            Everything the toolkit checks is consistent.
          </EmptyState>
        ) : (
          <Table size="small">
            <TableBody>
              {all.slice(0, TOP_FINDINGS).map((f, i) => (
                <TableRow
                  key={`${f.text}-${i}`}
                  hover
                  onClick={() => history.push(Router.createRouteURL(f.route))}
                  sx={{ cursor: 'pointer' }}
                >
                  <TableCell sx={{ width: SEVERITY_W }}>
                    <SeverityChip severity={f.severity} />
                  </TableCell>
                  <TableCell sx={{ width: MODULE_W }}>
                    {NAV.find(n => n.route === f.route)?.label}
                  </TableCell>
                  <TableCell>{f.text}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </Box>
  );
}
