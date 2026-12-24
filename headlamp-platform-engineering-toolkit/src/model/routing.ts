/**
 * North-south routing as configured: Ingress rules and Gateway API routes down to Services.
 * Everything here is declared intent; the Gateway/Ingress controller's status conditions are
 * reported separately as "accepted" / "programmed" so configuration is never presented as
 * observed traffic.
 */
import { Finding } from './findings';
import { Snapshot } from './snapshot';
import { Condition, Gateway, Ingress, Route } from './types';

export interface RouteEdge {
  /** "Ingress", "HTTPRoute", "GRPCRoute". */
  via: string;
  viaNamespace: string;
  viaName: string;
  host: string;
  path: string;
  serviceNamespace: string;
  service: string;
  port: string;
  tls: boolean;
  tlsSecret?: string;
  /** Gateway(s) the route is attached to, "ns/name[/section]". */
  parents: string[];
  weight?: number;
  /** Controller status: true accepted, false rejected, null unknown. */
  accepted: boolean | null;
  acceptedMessage?: string;
}

const condTrue = (conds: Condition[] | undefined, type: string): boolean | null => {
  const c = conds?.find(x => x.type === type);
  return c ? c.status === 'True' : null;
};

const portText = (p?: { number?: number; name?: string }) =>
  p?.number !== undefined ? String(p.number) : p?.name ?? '';

export function ingressEdges(ing: Ingress): RouteEdge[] {
  const ns = ing.metadata.namespace ?? '';
  const tlsFor = (host: string) =>
    (ing.spec?.tls ?? []).find(t => !t.hosts?.length || t.hosts.includes(host));
  const lb = ing.status?.loadBalancer?.ingress ?? [];
  const base = {
    via: 'Ingress',
    viaNamespace: ns,
    viaName: ing.metadata.name,
    serviceNamespace: ns,
    parents: ing.spec?.ingressClassName ? [`class ${ing.spec.ingressClassName}`] : [],
    // An Ingress has no accepted condition; an address in status means a controller took it.
    accepted: lb.length ? true : null,
  };
  const rules = (ing.spec?.rules ?? []).flatMap(rule =>
    (rule.http?.paths ?? [])
      .filter(p => p.backend.service)
      .map(p => {
        const host = rule.host ?? '*';
        const tls = tlsFor(host);
        return {
          ...base,
          host,
          path: p.path ?? '/',
          service: p.backend.service?.name ?? '',
          port: portText(p.backend.service?.port),
          tls: !!tls,
          tlsSecret: tls?.secretName,
        };
      })
  );
  const def = ing.spec?.defaultBackend?.service;
  return def
    ? [
        ...rules,
        {
          ...base,
          host: '*',
          path: '(default backend)',
          service: def.name,
          port: portText(def.port),
          tls: false,
        },
      ]
    : rules;
}

export function routeEdges(kind: 'HTTPRoute' | 'GRPCRoute', r: Route, gateways: Gateway[] | null) {
  const ns = r.metadata.namespace ?? '';
  const parents = (r.spec?.parentRefs ?? []).map(
    p => `${p.namespace ?? ns}/${p.name}${p.sectionName ? `/${p.sectionName}` : ''}`
  );
  const parentStatus = r.status?.parents ?? [];
  const accepted = parentStatus.length
    ? parentStatus.every(p => condTrue(p.conditions, 'Accepted') !== false)
    : null;
  const rejected = parentStatus
    .flatMap(p => p.conditions ?? [])
    .find(c => (c.type === 'Accepted' || c.type === 'ResolvedRefs') && c.status === 'False');
  // TLS is terminated by the listener of the parent Gateway, if that listener is HTTPS/TLS.
  const tlsListener = (r.spec?.parentRefs ?? []).some(p => {
    const gw = (gateways ?? []).find(
      g => g.metadata.name === p.name && (g.metadata.namespace ?? '') === (p.namespace ?? ns)
    );
    return (gw?.spec?.listeners ?? []).some(
      l =>
        (!p.sectionName || l.name === p.sectionName) &&
        (l.protocol === 'HTTPS' || l.protocol === 'TLS')
    );
  });
  const hosts = r.spec?.hostnames?.length ? r.spec.hostnames : ['*'];
  return (r.spec?.rules ?? []).flatMap(rule => {
    const paths = rule.matches?.length
      ? rule.matches.map(m => (m.path?.value ?? '/') + (m.method ? ` [${m.method}]` : ''))
      : ['/'];
    return (rule.backendRefs ?? [])
      .filter(b => (b.kind ?? 'Service') === 'Service' && !b.group)
      .flatMap(b =>
        hosts.flatMap(host =>
          paths.map(path => ({
            via: kind,
            viaNamespace: ns,
            viaName: r.metadata.name,
            host,
            path,
            serviceNamespace: b.namespace ?? ns,
            service: b.name,
            port: b.port !== undefined ? String(b.port) : '',
            tls: tlsListener,
            parents,
            weight: b.weight,
            accepted,
            acceptedMessage: rejected?.message,
          }))
        )
      );
  });
}

/** Every configured north-south edge in the cluster. */
export function allRouteEdges(s: Snapshot): RouteEdge[] {
  return [
    ...(s.ingresses ?? []).flatMap(ingressEdges),
    ...(s.httpRoutes ?? []).flatMap(r => routeEdges('HTTPRoute', r, s.gateways)),
    ...(s.grpcRoutes ?? []).flatMap(r => routeEdges('GRPCRoute', r, s.gateways)),
  ];
}

export interface GatewayView {
  gw: Gateway;
  namespace: string;
  name: string;
  className: string;
  addresses: string[];
  accepted: boolean | null;
  programmed: boolean | null;
  listeners: Array<{
    name: string;
    port: number;
    protocol: string;
    hostname: string;
    attachedRoutes: number | null;
    tlsSecrets: string[];
    programmed: boolean | null;
    message?: string;
  }>;
  findings: Finding[];
}

export function viewGateway(gw: Gateway): GatewayView {
  const ns = gw.metadata.namespace ?? '';
  const status = gw.status?.listeners ?? [];
  const listeners = (gw.spec?.listeners ?? []).map(l => {
    const st = status.find(x => x.name === l.name);
    const bad = st?.conditions?.find(c => c.status === 'False' && c.type !== 'Conflicted');
    return {
      name: l.name,
      port: l.port,
      protocol: l.protocol,
      hostname: l.hostname ?? '*',
      attachedRoutes: st?.attachedRoutes ?? null,
      tlsSecrets: (l.tls?.certificateRefs ?? [])
        .filter(c => (c.kind ?? 'Secret') === 'Secret')
        .map(c => `${c.namespace ?? ns}/${c.name}`),
      programmed: condTrue(st?.conditions, 'Programmed'),
      message: bad?.message,
    };
  });
  const accepted = condTrue(gw.status?.conditions, 'Accepted');
  const programmed = condTrue(gw.status?.conditions, 'Programmed');
  const findings: Finding[] = [];
  if (accepted === false)
    findings.push({ severity: 'error', text: 'Not accepted by its GatewayClass controller.' });
  if (programmed === false)
    findings.push({ severity: 'error', text: 'Not programmed: the data plane is not configured.' });
  listeners
    .filter(l => l.programmed === false || l.message)
    .forEach(l =>
      findings.push({
        severity: 'warning',
        text: `Listener ${l.name}: ${l.message ?? 'not programmed'}`,
      })
    );
  return {
    gw,
    namespace: ns,
    name: gw.metadata.name,
    className: gw.spec?.gatewayClassName ?? '',
    addresses: (gw.status?.addresses ?? gw.spec?.addresses ?? []).map(a => a.value),
    accepted,
    programmed,
    listeners,
    findings,
  };
}
