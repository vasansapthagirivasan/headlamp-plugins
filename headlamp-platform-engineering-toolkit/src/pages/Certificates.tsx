import { Icon } from '@iconify/react';
import {
  Alert,
  Box,
  Chip,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  Typography,
} from '@mui/material';
import React, { useMemo } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { GraphBox, GraphLink, LayeredGraph } from '../components/LayeredGraph';
import {
  GAP_MD,
  ICON_SM,
  PAGE_MAX_WIDTH,
  PAGE_PAD,
  SECTION_GAP,
  WEIGHT_BOLD,
} from '../components/layout';
import { kindStyle, SEVERITY_COLOR } from '../components/palette';
import {
  EmptyState,
  FindingList,
  KeyValues,
  ModuleLink,
  Mono,
  ObjLink,
  PageHeader,
  Panel,
  SeverityChip,
  StatTile,
  TileGrid,
  useQueryParams,
} from '../components/ui';
import {
  CertificateView,
  EXPIRY_CRITICAL_DAYS,
  EXPIRY_WARNING_DAYS,
  missingTlsSecrets,
  TlsView,
  viewCertificates,
  viewIssuers,
  viewTlsSecrets,
} from '../model/certs';
import { Severity, SEVERITY_RANK } from '../model/findings';
import { SnapshotKey } from '../model/snapshot';
import { ROUTES } from '../resources';
import { useSettings } from '../settings';

const KEYS: SnapshotKey[] = [
  'tlsSecrets',
  'secrets',
  'ingresses',
  'gateways',
  'httpRoutes',
  'grpcRoutes',
  'certificates',
  'issuers',
  'clusterIssuers',
  'certificateRequests',
];
type TabId = 'tls' | 'cert-manager' | 'usage';
const TABS: Array<{ id: TabId; label: string; icon: string }> = [
  { id: 'tls', label: 'TLS Secrets', icon: 'mdi:key-chain-variant' },
  { id: 'cert-manager', label: 'cert-manager', icon: 'mdi:certificate-outline' },
  { id: 'usage', label: 'Served by', icon: 'mdi:web' },
];
const TAB_H = 40;
const DATE_CHARS = 10;

function daysSeverity(d: number | null): Severity {
  if (d === null) return 'info';
  if (d < 0 || d <= EXPIRY_CRITICAL_DAYS) return 'error';
  return d <= EXPIRY_WARNING_DAYS ? 'warning' : 'ok';
}

function daysLabel(d: number | null): string {
  if (d === null) return 'unknown';
  return d < 0 ? `expired ${-d}d ago` : `${d} days`;
}

const SANS_SHOWN = 2;
function sanPreview(t: TlsView): string {
  const names = t.leaf?.dnsNames ?? [];
  if (!names.length) return '—';
  const more = names.length - SANS_SHOWN;
  return `${names.slice(0, SANS_SHOWN).join(', ')}${more > 0 ? ` +${more}` : ''}`;
}

const date = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, DATE_CHARS) : '—');

function chainGraph(v: TlsView): { columns: GraphBox[][]; links: GraphLink[] } {
  const certs = v.chain.map((c, i) => ({
    id: `c${i}`,
    kind: 'Certificate',
    title: c.cert.subjectCN || c.cert.subject,
    subtitle: `${c.cert.isCA ? 'CA · ' : ''}until ${date(c.cert.notAfter)}`,
    severity: c.cert.notAfter.getTime() < Date.now() ? ('error' as const) : undefined,
  }));
  const tail = v.chain[v.chain.length - 1];
  const ca = v.caCerts.map((c, i) => ({
    id: `ca${i}`,
    kind: 'Issuer',
    title: c.subjectCN || c.subject,
    subtitle: 'from ca.crt',
  }));
  const external: GraphBox[] =
    tail && tail.issuerFound === 'missing'
      ? [
          {
            id: 'ext',
            kind: 'Issuer',
            title: tail.cert.issuerCN || tail.cert.issuer,
            subtitle: 'not in the Secret',
            unverified: true,
          },
        ]
      : [];
  const links: GraphLink[] = [
    ...certs.slice(1).map((c, i) => ({ from: certs[i].id, to: c.id, label: 'issued by' })),
    ...(tail?.issuerFound === 'ca.crt'
      ? [
          {
            from: certs[certs.length - 1].id,
            to: `ca${Math.max(
              0,
              v.caCerts.findIndex(c => c.subject === tail.cert.issuer)
            )}`,
            label: 'issued by',
          },
        ]
      : []),
    ...external.map(e => ({
      from: certs[certs.length - 1].id,
      to: e.id,
      label: 'issued by',
      dashed: true,
    })),
  ];
  const served: GraphBox[] = v.usage.map((u, i) => ({
    id: `u${i}`,
    kind: u.via,
    title: u.name,
    subtitle: u.hosts.join(', ') || u.namespace,
    severity: u.uncovered.length ? 'error' : undefined,
  }));
  served.forEach(s => certs[0] && links.push({ from: s.id, to: certs[0].id, label: 'serves' }));
  return {
    columns: [served, ...certs.map(c => [c]), [...ca, ...external]].filter(c => c.length),
    links,
  };
}

function TlsDetail({ v }: { v: TlsView }) {
  const g = useMemo(() => chainGraph(v), [v]);
  const leaf = v.leaf;
  return (
    <Box display="flex" flexDirection="column" gap={SECTION_GAP} mb={SECTION_GAP}>
      <Panel
        title={`Secret ${v.namespace}/${v.name}`}
        icon={kindStyle('Secret').icon}
        actions={
          <>
            <SeverityChip severity={daysSeverity(v.daysLeft)} label={daysLabel(v.daysLeft)} />
            <ModuleLink
              route={ROUTES.dependencies}
              query={{ id: `Secret/${v.namespace}/${v.name}` }}
            >
              Dependencies
            </ModuleLink>
          </>
        }
      >
        {g.columns.length ? (
          <LayeredGraph
            columns={g.columns}
            links={g.links}
            ariaLabel={`Certificate chain of ${v.name}`}
          />
        ) : (
          <Typography variant="body2">No certificate in tls.crt.</Typography>
        )}
      </Panel>
      <Box
        display="grid"
        gap={SECTION_GAP}
        gridTemplateColumns={{ xs: '1fr', lg: '1fr 1fr' }}
        alignItems="start"
      >
        <Panel
          title="Leaf certificate"
          icon="mdi:certificate-outline"
          subtitle="Parsed from tls.crt. The private key value is discarded when the Secret is read and is never shown."
        >
          {leaf ? (
            <KeyValues
              rows={[
                ['Subject', <Mono key="s">{leaf.subject}</Mono>],
                ['Issuer', <Mono key="i">{leaf.issuer}</Mono>],
                ['DNS names', leaf.dnsNames.join(', ') || '—'],
                ['IP addresses', leaf.ipAddresses.join(', ') || '—'],
                ['Valid', `${date(leaf.notBefore)} → ${date(leaf.notAfter)}`],
                ['Key', leaf.keyAlgorithm],
                ['Signature', leaf.signatureAlgorithm],
                ['Serial', <Mono key="n">{leaf.serial}</Mono>],
                [
                  'Chain',
                  `${v.chain.length} cert(s) in tls.crt${
                    v.caCerts.length ? ` + ${v.caCerts.length} in ca.crt` : ''
                  }`,
                ],
                ['Private key', v.hasKey ? 'tls.key present (value not read)' : 'missing'],
                [
                  'Managed by',
                  v.managedBy ? (
                    <ModuleLink key="m" route={ROUTES.certificates} query={{ tab: 'cert-manager' }}>
                      Certificate {v.managedBy.metadata.name}
                    </ModuleLink>
                  ) : (
                    'not cert-manager'
                  ),
                ],
              ]}
            />
          ) : (
            <Alert severity="error">tls.crt has no parseable certificate.</Alert>
          )}
        </Panel>
        <Panel title="Findings" icon="mdi:stethoscope">
          <FindingList
            findings={v.findings}
            empty="Valid, covers its hosts and is not near expiry."
          />
        </Panel>
      </Box>
    </Box>
  );
}

function CmTable({ certs }: { certs: CertificateView[] }) {
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          {[
            'Certificate',
            'Namespace',
            'Ready',
            'Issuer',
            'Secret',
            'Not after',
            'Renews',
            'Finding',
          ].map(h => (
            <TableCell key={h}>{h}</TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        {certs.map(c => (
          <TableRow key={`${c.namespace}/${c.name}`}>
            <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{c.name}</TableCell>
            <TableCell>{c.namespace}</TableCell>
            <TableCell>
              <SeverityChip
                severity={c.ready?.status === 'True' ? 'ok' : 'error'}
                label={c.ready?.status === 'True' ? 'Ready' : c.ready?.reason ?? 'Not ready'}
              />
            </TableCell>
            <TableCell>
              {c.issuerKind} {c.issuerName}
              {!c.issuer && (
                <Box component="span" color={SEVERITY_COLOR.error}>
                  {' '}
                  (missing)
                </Box>
              )}
            </TableCell>
            <TableCell>
              {c.secretExists ? (
                <ModuleLink
                  route={ROUTES.certificates}
                  query={{ ns: c.namespace, secret: c.cert.spec?.secretName }}
                >
                  {c.cert.spec?.secretName}
                </ModuleLink>
              ) : (
                `${c.cert.spec?.secretName} (not yet)`
              )}
            </TableCell>
            <TableCell>{date(c.notAfter)}</TableCell>
            <TableCell>{date(c.renewalTime)}</TableCell>
            <TableCell>
              <Typography variant="body2" color="text.secondary">
                {c.findings[0]?.text ?? '—'}
              </Typography>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function Certificates() {
  const state = useSnapshot(KEYS);
  const s = state.snapshot;
  const settings = useSettings();
  const [params, setParams] = useQueryParams();
  const tab = (TABS.find(t => t.id === params.get('tab'))?.id ?? 'tls') as TabId;
  const tls = useMemo(() => viewTlsSecrets(s), [s]);
  const issuers = useMemo(() => viewIssuers(s), [s]);
  const cm = useMemo(() => viewCertificates(s, issuers), [s, issuers]);
  const missing = useMemo(() => missingTlsSecrets(s), [s]);
  const selected = tls.find(
    t => t.namespace === params.get('ns') && t.name === params.get('secret')
  );
  const expired = tls.filter(t => t.daysLeft !== null && t.daysLeft < 0);
  const soon = tls.filter(
    t => t.daysLeft !== null && t.daysLeft >= 0 && t.daysLeft <= EXPIRY_WARNING_DAYS
  );
  const mismatched = tls.filter(t => t.usage.some(u => u.uncovered.length));
  const cmInstalled =
    s.certificates !== null && state.lists.certificates?.status !== 'not-installed';
  const sorted = [...tls].sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.daysLeft ?? 0) - (b.daysLeft ?? 0)
  );

  return (
    <Box p={PAGE_PAD} maxWidth={PAGE_MAX_WIDTH}>
      <PageHeader route={ROUTES.certificates} state={state} />
      {(!settings.readTlsSecrets || state.lists.tlsSecrets?.status === 'forbidden') && (
        <Alert severity="info" sx={{ mb: GAP_MD }}>
          {settings.readTlsSecrets
            ? 'No permission to read kubernetes.io/tls Secrets: expiry comes from cert-manager status only.'
            : 'Reading TLS Secrets is turned off in settings: expiry comes from cert-manager status only.'}
        </Alert>
      )}
      <TileGrid>
        <StatTile
          icon="mdi:key-chain-variant"
          label="TLS Secrets"
          value={tls.length}
          sub={`${tls.filter(t => t.usage.length).length} served by Ingress / Gateway`}
          accent={kindStyle('Secret').color}
          onClick={() => setParams({ tab: 'tls' })}
        />
        <StatTile
          icon="mdi:calendar-remove"
          label="Expired"
          value={expired.length}
          sub="clients reject these"
          severity={expired.length ? 'error' : 'ok'}
        />
        <StatTile
          icon="mdi:calendar-alert"
          label={`≤ ${EXPIRY_WARNING_DAYS} days`}
          value={soon.length}
          sub="expiring soon (renewal-aware)"
          severity={soon.length ? 'warning' : 'ok'}
        />
        <StatTile
          icon="mdi:web-remove"
          label="Host mismatches"
          value={mismatched.length}
          sub="served host not in the SANs"
          severity={mismatched.length ? 'error' : 'ok'}
          onClick={() => setParams({ tab: 'usage' })}
        />
        <StatTile
          icon="mdi:certificate-outline"
          label="cert-manager"
          value={
            cmInstalled
              ? `${cm.filter(c => c.ready?.status === 'True').length} / ${cm.length}`
              : '—'
          }
          sub={cmInstalled ? `ready · ${issuers.length} issuer(s)` : 'not installed'}
          severity={cm.some(c => c.severity === 'error') ? 'error' : 'ok'}
          onClick={() => setParams({ tab: 'cert-manager' })}
        />
      </TileGrid>
      {missing.length > 0 && (
        <Box mb={SECTION_GAP}>
          <Panel title="Missing TLS Secrets" icon="mdi:key-remove">
            <FindingList
              findings={missing.map(m => ({
                severity: 'error' as const,
                text: `${m.via} ${m.namespace}/${m.name} references Secret ${
                  m.secret
                }, which does not exist (hosts ${m.hosts.join(', ') || '—'}).`,
              }))}
            />
          </Panel>
        </Box>
      )}
      {selected && <TlsDetail v={selected} />}
      <Tabs
        value={tab}
        onChange={(_, t: TabId) => setParams({ tab: t })}
        variant="scrollable"
        scrollButtons="auto"
        sx={{ mb: GAP_MD }}
      >
        {TABS.map(t => (
          <Tab
            key={t.id}
            value={t.id}
            label={t.label}
            icon={<Icon icon={t.icon} width={ICON_SM} />}
            iconPosition="start"
            sx={{ textTransform: 'none', minHeight: TAB_H }}
          />
        ))}
      </Tabs>
      {tab === 'tls' && (
        <Panel pad={false}>
          {!tls.length ? (
            <EmptyState icon="mdi:key-chain-variant" title="No TLS Secrets" />
          ) : (
            <Box sx={{ overflowX: 'auto' }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {[
                      'Secret',
                      'Namespace',
                      'Subject',
                      'SANs',
                      'Issuer',
                      'Expires',
                      'Left',
                      'Managed',
                      'Served by',
                      'Finding',
                    ].map(h => (
                      <TableCell key={h}>{h}</TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {sorted.map(t => (
                    <TableRow
                      key={`${t.namespace}/${t.name}`}
                      hover
                      selected={selected === t}
                      onClick={() => setParams({ ns: t.namespace, secret: t.name })}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>{t.name}</TableCell>
                      <TableCell>{t.namespace}</TableCell>
                      <TableCell>{t.leaf?.subjectCN || '—'}</TableCell>
                      <TableCell>{sanPreview(t)}</TableCell>
                      <TableCell>
                        {t.leaf?.selfSigned ? 'self-signed' : t.leaf?.issuerCN ?? '—'}
                      </TableCell>
                      <TableCell>{date(t.leaf?.notAfter)}</TableCell>
                      <TableCell>
                        <SeverityChip
                          severity={daysSeverity(t.daysLeft)}
                          label={daysLabel(t.daysLeft)}
                        />
                      </TableCell>
                      <TableCell>
                        {t.managedBy ? <Chip size="small" label="cert-manager" /> : '—'}
                      </TableCell>
                      <TableCell>
                        {t.usage.map(u => `${u.via} ${u.name}`).join(', ') || '—'}
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" color="text.secondary">
                          {t.findings[0]?.text ?? '—'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Box>
          )}
        </Panel>
      )}
      {tab === 'cert-manager' && (
        <Box display="flex" flexDirection="column" gap={SECTION_GAP}>
          {!cmInstalled ? (
            <Alert severity="info">
              cert-manager is not installed (cert-manager.io/v1 is not served), or its resources
              cannot be listed.
            </Alert>
          ) : (
            <>
              <Panel
                title={`Certificates (${cm.length})`}
                icon="mdi:certificate-outline"
                pad={false}
              >
                <Box sx={{ overflowX: 'auto' }}>
                  <CmTable
                    certs={[...cm].sort(
                      (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
                    )}
                  />
                </Box>
              </Panel>
              <Panel title={`Issuers (${issuers.length})`} icon="mdi:stamper" pad={false}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      {['Issuer', 'Kind', 'Type', 'Ready', 'Certificates', 'Finding'].map(h => (
                        <TableCell key={h}>{h}</TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {issuers.map(i => (
                      <TableRow key={`${i.kind}/${i.namespace}/${i.name}`}>
                        <TableCell sx={{ fontWeight: WEIGHT_BOLD }}>
                          {i.namespace ? `${i.namespace}/` : ''}
                          {i.name}
                        </TableCell>
                        <TableCell>{i.kind}</TableCell>
                        <TableCell>{i.type}</TableCell>
                        <TableCell>
                          <SeverityChip
                            severity={i.ready?.status === 'True' ? 'ok' : 'error'}
                            label={
                              i.ready?.status === 'True' ? 'Ready' : i.ready?.reason ?? 'Not ready'
                            }
                          />
                        </TableCell>
                        <TableCell>{i.certificates}</TableCell>
                        <TableCell>{i.findings[0]?.text ?? '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Panel>
            </>
          )}
        </Box>
      )}
      {tab === 'usage' && (
        <Panel pad={false}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {['Served by', 'Hosts', 'Secret', 'Covers hosts', 'Expires'].map(h => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {tls
                .flatMap(t => t.usage.map(u => ({ t, u })))
                .map(({ t, u }) => (
                  <TableRow key={`${u.via}/${u.namespace}/${u.name}/${t.name}`}>
                    <TableCell>
                      <ObjLink
                        kind={u.via}
                        namespace={u.namespace}
                        name={u.name.split('/')[0]}
                        icon
                      >{`${u.via} ${u.name}`}</ObjLink>
                    </TableCell>
                    <TableCell>{u.hosts.join(', ') || '—'}</TableCell>
                    <TableCell>
                      <ModuleLink
                        route={ROUTES.certificates}
                        query={{ ns: t.namespace, secret: t.name }}
                      >
                        {t.namespace}/{t.name}
                      </ModuleLink>
                    </TableCell>
                    <TableCell>
                      {u.uncovered.length ? (
                        <SeverityChip severity="error" label={`not: ${u.uncovered.join(', ')}`} />
                      ) : (
                        <SeverityChip severity="ok" label="yes" />
                      )}
                    </TableCell>
                    <TableCell>
                      <SeverityChip
                        severity={daysSeverity(t.daysLeft)}
                        label={daysLabel(t.daysLeft)}
                      />
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Box>
  );
}
