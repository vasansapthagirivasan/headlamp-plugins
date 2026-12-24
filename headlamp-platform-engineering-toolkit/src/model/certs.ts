/**
 * Certificate inventory: kubernetes.io/tls Secrets (parsed public certificates), cert-manager
 * Certificates and Issuers, and where each certificate is served (Ingress tls, Gateway
 * listeners). Expiry severity accounts for automatic renewal: a cert-manager Certificate that is
 * Ready with a future renewalTime is information, not an alarm.
 */
import { Finding, Severity, worst } from './findings';
import { routeEdges } from './routing';
import { Snapshot } from './snapshot';
import { CmCertificate, CmIssuer, Condition, SecretMeta } from './types';
import { Cert, coversHost, parseSecretField } from './x509';

const DAY_MS = 86_400_000;
export const EXPIRY_CRITICAL_DAYS = 7;
export const EXPIRY_WARNING_DAYS = 30;

export interface Usage {
  via: 'Ingress' | 'Gateway';
  namespace: string;
  name: string;
  hosts: string[];
  /** Hosts the certificate does not cover. */
  uncovered: string[];
}

export interface ChainLink {
  cert: Cert;
  /** Where the issuer was found: next cert in tls.crt, ca.crt, self-signed, or not present. */
  issuerFound: 'bundle' | 'ca.crt' | 'self' | 'missing';
}

export interface TlsView {
  namespace: string;
  name: string;
  secret: SecretMeta;
  leaf: Cert | null;
  chain: ChainLink[];
  caCerts: Cert[];
  parseErrors: number;
  daysLeft: number | null;
  managedBy: CmCertificate | null;
  usage: Usage[];
  hasKey: boolean;
  findings: Finding[];
  severity: Severity;
}

export interface CertificateView {
  cert: CmCertificate;
  namespace: string;
  name: string;
  ready: Condition | undefined;
  issuerKind: string;
  issuerName: string;
  issuer: CmIssuer | null;
  secretExists: boolean | null;
  notAfter: Date | null;
  renewalTime: Date | null;
  findings: Finding[];
  severity: Severity;
}

export interface IssuerView {
  issuer: CmIssuer;
  kind: 'Issuer' | 'ClusterIssuer';
  namespace?: string;
  name: string;
  type: string;
  ready: Condition | undefined;
  certificates: number;
  findings: Finding[];
}

const DATE_CHARS = 10;
const DATE_TIME_CHARS = 16;
const isoDate = (d: Date) => d.toISOString().slice(0, DATE_CHARS);
const dateTime = (d: Date) => d.toISOString().slice(0, DATE_TIME_CHARS).replace('T', ' ');

const cond = (c: Condition[] | undefined, type: string) => c?.find(x => x.type === type);
const days = (d: Date, now: number) => Math.floor((d.getTime() - now) / DAY_MS);

/** Orders a bundle leaf-first and records where each issuer comes from. */
function chainOf(certs: Cert[], ca: Cert[]): ChainLink[] {
  return certs.map((c, i) => {
    if (c.selfSigned) return { cert: c, issuerFound: 'self' };
    if (certs.slice(i + 1).some(n => n.subject === c.issuer))
      return { cert: c, issuerFound: 'bundle' };
    if (ca.some(n => n.subject === c.issuer)) return { cert: c, issuerFound: 'ca.crt' };
    return { cert: c, issuerFound: 'missing' };
  });
}

function expiryFinding(daysLeft: number, notAfter: Date, renewing: Date | null): Finding | null {
  const when = isoDate(notAfter);
  if (daysLeft < 0) return { severity: 'error', text: `Expired on ${when}: clients reject it.` };
  if (renewing && renewing.getTime() > Date.now())
    return daysLeft <= EXPIRY_WARNING_DAYS
      ? {
          severity: 'info',
          text: `Expires in ${daysLeft} day(s); cert-manager renews it at ${dateTime(renewing)}.`,
        }
      : null;
  if (daysLeft <= EXPIRY_CRITICAL_DAYS)
    return {
      severity: 'error',
      text: `Expires in ${daysLeft} day(s) (${when}) and is not managed by cert-manager.`,
    };
  if (daysLeft <= EXPIRY_WARNING_DAYS)
    return { severity: 'warning', text: `Expires in ${daysLeft} day(s) (${when}).` };
  return null;
}

/** Where each TLS Secret is served, keyed "namespace/name". */
function usageIndex(s: Snapshot): Map<string, Array<Omit<Usage, 'uncovered'>>> {
  const out = new Map<string, Array<Omit<Usage, 'uncovered'>>>();
  const add = (key: string, u: Omit<Usage, 'uncovered'>) =>
    out.set(key, [...(out.get(key) ?? []), u]);
  (s.ingresses ?? []).forEach(ing =>
    (ing.spec?.tls ?? []).forEach(t => {
      if (t.secretName)
        add(`${ing.metadata.namespace}/${t.secretName}`, {
          via: 'Ingress',
          namespace: ing.metadata.namespace ?? '',
          name: ing.metadata.name,
          hosts: t.hosts?.length
            ? t.hosts
            : (ing.spec?.rules ?? []).map(r => r.host ?? '').filter(Boolean),
        });
    })
  );
  (s.gateways ?? []).forEach(gw => {
    const ns = gw.metadata.namespace ?? '';
    const routeHosts = (listener: string) =>
      [...(s.httpRoutes ?? []), ...(s.grpcRoutes ?? [])]
        .flatMap(r => routeEdges('HTTPRoute', r, s.gateways))
        .filter(e =>
          e.parents.some(
            p => p === `${ns}/${gw.metadata.name}/${listener}` || p === `${ns}/${gw.metadata.name}`
          )
        )
        .map(e => e.host)
        .filter(h => h !== '*');
    (gw.spec?.listeners ?? []).forEach(l =>
      (l.tls?.certificateRefs ?? [])
        .filter(c => (c.kind ?? 'Secret') === 'Secret')
        .forEach(c =>
          add(`${c.namespace ?? ns}/${c.name}`, {
            via: 'Gateway',
            namespace: ns,
            name: `${gw.metadata.name}/${l.name}`,
            hosts: [...new Set([...(l.hostname ? [l.hostname] : []), ...routeHosts(l.name)])],
          })
        )
    );
  });
  return out;
}

export function viewTlsSecrets(s: Snapshot, now = Date.now()): TlsView[] {
  const usage = usageIndex(s);
  return (s.tlsSecrets ?? []).map(secret => {
    const ns = secret.metadata.namespace ?? '';
    const name = secret.metadata.name;
    const tls = parseSecretField(secret.certs?.tlsCrt);
    const ca = parseSecretField(secret.certs?.caCrt);
    const chain = chainOf(tls.certs, ca.certs);
    const leaf = tls.certs[0] ?? null;
    const managedBy =
      (s.certificates ?? []).find(
        c => c.metadata.namespace === ns && c.spec?.secretName === name
      ) ?? null;
    const renewal = managedBy?.status?.renewalTime ? new Date(managedBy.status.renewalTime) : null;
    const used: Usage[] = (usage.get(`${ns}/${name}`) ?? []).map(u => ({
      ...u,
      uncovered: leaf ? u.hosts.filter(h => !h.includes('*') && !coversHost(leaf, h)) : [],
    }));
    const findings: Finding[] = [];
    if (!secret.certs?.tlsCrt) findings.push({ severity: 'error', text: 'tls.crt is empty.' });
    if (tls.errors + ca.errors)
      findings.push({
        severity: 'error',
        text: `${tls.errors + ca.errors} certificate block(s) could not be parsed.`,
      });
    const daysLeft = leaf ? days(leaf.notAfter, now) : null;
    const exp =
      leaf && daysLeft !== null
        ? expiryFinding(
            daysLeft,
            leaf.notAfter,
            managedBy && cond(managedBy.status?.conditions, 'Ready')?.status === 'True'
              ? renewal
              : null
          )
        : null;
    if (exp) findings.push(exp);
    if (leaf && leaf.notBefore.getTime() > now)
      findings.push({ severity: 'warning', text: `Not valid before ${isoDate(leaf.notBefore)}.` });
    used
      .filter(u => u.uncovered.length)
      .forEach(u =>
        findings.push({
          severity: 'error',
          text: `${u.via} ${u.name} serves ${u.uncovered.join(
            ', '
          )}, which the certificate does not cover (SANs: ${
            leaf?.dnsNames.join(', ') || leaf?.subjectCN
          }).`,
        })
      );
    const missing = chain.find(c => c.issuerFound === 'missing');
    if (missing && used.length)
      findings.push({
        severity: 'info',
        text: `Chain ends at "${
          missing.cert.issuerCN || missing.cert.issuer
        }", which is not in the Secret: clients must already trust it (a public CA) or the intermediate is missing.`,
      });
    if (leaf?.selfSigned && used.length)
      findings.push({
        severity: 'warning',
        text: 'Self-signed certificate served to clients: browsers and most clients reject it.',
      });
    if (!(secret.keys ?? []).includes('tls.key'))
      findings.push({
        severity: 'error',
        text: 'No tls.key entry: the Secret cannot be used for TLS.',
      });
    return {
      namespace: ns,
      name,
      secret,
      leaf,
      chain,
      caCerts: ca.certs,
      parseErrors: tls.errors + ca.errors,
      daysLeft,
      managedBy,
      usage: used,
      hasKey: (secret.keys ?? []).includes('tls.key'),
      findings,
      severity: worst(findings),
    };
  });
}

const ISSUER_TYPE: Array<[keyof NonNullable<CmIssuer['spec']>, string]> = [
  ['acme', 'ACME'],
  ['ca', 'CA'],
  ['selfSigned', 'Self-signed'],
  ['vault', 'Vault'],
  ['venafi', 'Venafi'],
];

export function viewIssuers(s: Snapshot): IssuerView[] {
  const all = [
    ...(s.issuers ?? []).map(i => ({ i, kind: 'Issuer' as const })),
    ...(s.clusterIssuers ?? []).map(i => ({ i, kind: 'ClusterIssuer' as const })),
  ];
  return all.map(({ i, kind }) => {
    const ready = cond(i.status?.conditions, 'Ready');
    const findings: Finding[] = [];
    if (ready?.status === 'False')
      findings.push({
        severity: 'error',
        text: `Not ready: ${ready.message ?? ready.reason ?? ''}`,
      });
    const certificates = (s.certificates ?? []).filter(
      c =>
        c.spec?.issuerRef.name === i.metadata.name &&
        (c.spec.issuerRef.kind ?? 'Issuer') === kind &&
        (kind === 'ClusterIssuer' || c.metadata.namespace === i.metadata.namespace)
    ).length;
    return {
      issuer: i,
      kind,
      namespace: i.metadata.namespace,
      name: i.metadata.name,
      type: ISSUER_TYPE.find(([k]) => i.spec?.[k] !== undefined)?.[1] ?? 'external',
      ready,
      certificates,
      findings,
    };
  });
}

export function viewCertificates(
  s: Snapshot,
  issuers: IssuerView[],
  now = Date.now()
): CertificateView[] {
  const secretNames = s.secrets ?? s.tlsSecrets;
  return (s.certificates ?? []).map(c => {
    const ns = c.metadata.namespace ?? '';
    const ready = cond(c.status?.conditions, 'Ready');
    const issuerKind = c.spec?.issuerRef.kind ?? 'Issuer';
    const issuerName = c.spec?.issuerRef.name ?? '';
    const external = !!c.spec?.issuerRef.group && c.spec.issuerRef.group !== 'cert-manager.io';
    const issuer =
      issuers.find(
        i =>
          i.kind === issuerKind &&
          i.name === issuerName &&
          (issuerKind === 'ClusterIssuer' || i.namespace === ns)
      )?.issuer ?? null;
    const secretExists =
      secretNames === null
        ? null
        : secretNames.some(
            x => x.metadata.namespace === ns && x.metadata.name === c.spec?.secretName
          );
    const notAfter = c.status?.notAfter ? new Date(c.status.notAfter) : null;
    const renewalTime = c.status?.renewalTime ? new Date(c.status.renewalTime) : null;
    const findings: Finding[] = [];
    if (!external && !issuer && (s.issuers !== null || s.clusterIssuers !== null))
      findings.push({
        severity: 'error',
        text: `${issuerKind} "${issuerName}" does not exist: the certificate can never be issued.`,
      });
    const issuerReady = issuer ? cond(issuer.status?.conditions, 'Ready') : undefined;
    if (issuer && issuerReady?.status === 'False')
      findings.push({
        severity: 'error',
        text: `${issuerKind} ${issuerName} is not ready: ${issuerReady.message ?? ''}`,
      });
    if (ready?.status !== 'True')
      findings.push({
        severity: 'error',
        text: `Not ready: ${ready?.reason ?? 'no Ready condition'}${
          ready?.message ? ` — ${ready.message}` : ''
        }`,
      });
    if (c.status?.failedIssuanceAttempts)
      findings.push({
        severity: 'warning',
        text: `${c.status.failedIssuanceAttempts} failed issuance attempt(s); last at ${
          c.status.lastFailureTime ?? '?'
        }.`,
      });
    if (secretExists === false)
      findings.push({
        severity: ready?.status === 'True' ? 'error' : 'info',
        text: `Secret ${c.spec?.secretName} does not exist yet.`,
      });
    if (notAfter) {
      const exp = expiryFinding(
        days(notAfter, now),
        notAfter,
        ready?.status === 'True' ? renewalTime : null
      );
      if (exp) findings.push(exp);
    }
    if (renewalTime && ready?.status === 'True' && renewalTime.getTime() < now - DAY_MS)
      findings.push({
        severity: 'warning',
        text: `Renewal was due ${isoDate(renewalTime)} but has not happened.`,
      });
    return {
      cert: c,
      namespace: ns,
      name: c.metadata.name,
      ready,
      issuerKind,
      issuerName,
      issuer,
      secretExists,
      notAfter,
      renewalTime,
      findings,
      severity: worst(findings),
    };
  });
}

/** TLS Secret names referenced by Ingress / Gateway that do not exist. */
export function missingTlsSecrets(
  s: Snapshot
): Array<Omit<Usage, 'uncovered'> & { secret: string }> {
  if (s.tlsSecrets === null) return [];
  const have = new Set(
    [...(s.tlsSecrets ?? []), ...(s.secrets ?? [])].map(
      x => `${x.metadata.namespace}/${x.metadata.name}`
    )
  );
  return [...usageIndex(s).entries()]
    .filter(([k]) => !have.has(k))
    .flatMap(([k, us]) => us.map(u => ({ ...u, secret: k })));
}
