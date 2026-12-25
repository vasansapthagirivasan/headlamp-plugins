/**
 * The resource relationship engine. Every edge points from the DEPENDENT to its DEPENDENCY
 * ("Pod mounts PVC", "Ingress routes to Service", "Pod is owned by ReplicaSet"), so:
 *   - dependencies(x)  = forward traversal: what x needs to work,
 *   - impact(x)        = reverse traversal over hard edges: what breaks if x breaks.
 * Soft edges (NetworkPolicy, PDB, HPA scaling) are relationships but not hard dependencies.
 *
 * A reference to an object that does not exist becomes a node with `missing: true`, but only
 * when the referenced kind could be listed. When the list is unknown (RBAC) the node is
 * `unverified`, so a permission gap is never reported as a broken reference.
 */
import { Finding } from './findings';
import { selectorMatches } from './labels';
import { ObjRef, refId } from './owners';
import { inventoryRefs } from './release/adapters';
import { allRouteEdges } from './routing';
import { selectedPods, serviceIndex } from './services';
import { Snapshot } from './snapshot';
import { KubeObject, LabelSelector, PodSpec, PodTemplate, Workload } from './types';

export type EdgeType =
  | 'owned-by'
  | 'selects'
  | 'routes-to'
  | 'attached-to'
  | 'tls'
  | 'class'
  | 'mounts'
  | 'env'
  | 'service-account'
  | 'pull-secret'
  | 'runs-on'
  | 'bound-to'
  | 'csi-driver'
  | 'managed-by'
  | 'issued-by'
  | 'targets'
  | 'protects'
  | 'policy';

export const EDGE_LABEL: Record<EdgeType, string> = {
  'owned-by': 'owned by',
  selects: 'selects',
  'routes-to': 'routes to',
  'attached-to': 'attached to',
  tls: 'TLS from',
  class: 'class',
  mounts: 'mounts',
  env: 'env from',
  'service-account': 'runs as',
  'pull-secret': 'pulls with',
  'runs-on': 'runs on',
  'bound-to': 'bound to',
  'csi-driver': 'CSI driver',
  'managed-by': 'managed by',
  'issued-by': 'issued by',
  targets: 'scales',
  protects: 'protects',
  policy: 'policy for',
};

const SOFT: Set<EdgeType> = new Set(['protects', 'policy']);

export interface GNode extends ObjRef {
  id: string;
  /** Referenced but absent (the kind was listed and the object is not there). */
  missing: boolean;
  /** Referenced, but its kind could not be listed: existence unknown. */
  unverified: boolean;
  /** Every reference to it is optional (configMap.optional: true). */
  optional: boolean;
}

export interface GEdge {
  from: string;
  to: string;
  type: EdgeType;
  soft: boolean;
  detail?: string;
}

export interface Graph {
  nodes: Map<string, GNode>;
  out: Map<string, GEdge[]>;
  in: Map<string, GEdge[]>;
}

/** Which snapshot list proves existence of a kind. */
const KIND_SOURCE: Record<string, keyof Snapshot> = {
  Pod: 'pods',
  Service: 'services',
  Node: 'nodes',
  ConfigMap: 'configMaps',
  Secret: 'secrets',
  ServiceAccount: 'serviceAccounts',
  PersistentVolumeClaim: 'pvcs',
  PersistentVolume: 'pvs',
  StorageClass: 'storageClasses',
  CSIDriver: 'csiDrivers',
  Deployment: 'deployments',
  ReplicaSet: 'replicaSets',
  StatefulSet: 'statefulSets',
  DaemonSet: 'daemonSets',
  Job: 'jobs',
  CronJob: 'cronJobs',
  HorizontalPodAutoscaler: 'hpas',
  PodDisruptionBudget: 'pdbs',
  Ingress: 'ingresses',
  IngressClass: 'ingressClasses',
  NetworkPolicy: 'networkPolicies',
  Gateway: 'gateways',
  GatewayClass: 'gatewayClasses',
  HTTPRoute: 'httpRoutes',
  GRPCRoute: 'grpcRoutes',
  Certificate: 'certificates',
  Issuer: 'issuers',
  ClusterIssuer: 'clusterIssuers',
  Application: 'argoApplications',
  HelmRelease: 'fluxHelmReleases',
  Kustomization: 'fluxKustomizations',
};

/** Kinds without a namespace: an owner reference to one of them is cluster-wide. */
const CLUSTER_SCOPED = new Set([
  'Node',
  'Namespace',
  'PersistentVolume',
  'StorageClass',
  'CSIDriver',
  'IngressClass',
  'GatewayClass',
  'ClusterIssuer',
  'ClusterRole',
  'PriorityClass',
]);

/** Kinds put into the graph as first-class objects (in this order). */
const LISTED: Array<[string, keyof Snapshot]> = Object.entries(KIND_SOURCE).filter(
  ([kind]) => kind !== 'CSIDriver'
);

interface PodRefs {
  configMaps: Array<{ name: string; optional: boolean; via: string }>;
  secrets: Array<{ name: string; optional: boolean; via: string }>;
  pvcs: string[];
}

/** Every ConfigMap, Secret and PVC a pod spec references, and how. */
export function podSpecRefs(spec: PodSpec | undefined): PodRefs {
  const out: PodRefs = { configMaps: [], secrets: [], pvcs: [] };
  if (!spec) return out;
  (spec.volumes ?? []).forEach(v => {
    if (v.configMap)
      out.configMaps.push({
        name: v.configMap.name,
        optional: !!v.configMap.optional,
        via: `volume ${v.name}`,
      });
    if (v.secret)
      out.secrets.push({
        name: v.secret.secretName,
        optional: !!v.secret.optional,
        via: `volume ${v.name}`,
      });
    if (v.persistentVolumeClaim) out.pvcs.push(v.persistentVolumeClaim.claimName);
    (v.projected?.sources ?? []).forEach(src => {
      if (src.configMap)
        out.configMaps.push({
          name: src.configMap.name,
          optional: false,
          via: `projected ${v.name}`,
        });
      if (src.secret)
        out.secrets.push({ name: src.secret.name, optional: false, via: `projected ${v.name}` });
    });
  });
  [...(spec.initContainers ?? []), ...spec.containers].forEach(c => {
    (c.env ?? []).forEach(e => {
      const cm = e.valueFrom?.configMapKeyRef;
      const sec = e.valueFrom?.secretKeyRef;
      if (cm)
        out.configMaps.push({
          name: cm.name,
          optional: !!cm.optional,
          via: `env ${e.name} (${c.name})`,
        });
      if (sec)
        out.secrets.push({
          name: sec.name,
          optional: !!sec.optional,
          via: `env ${e.name} (${c.name})`,
        });
    });
    (c.envFrom ?? []).forEach(e => {
      if (e.configMapRef)
        out.configMaps.push({
          name: e.configMapRef.name,
          optional: !!e.configMapRef.optional,
          via: `envFrom (${c.name})`,
        });
      if (e.secretRef)
        out.secrets.push({
          name: e.secretRef.name,
          optional: !!e.secretRef.optional,
          via: `envFrom (${c.name})`,
        });
    });
  });
  return out;
}

export function buildGraph(s: Snapshot): Graph {
  const nodes = new Map<string, GNode>();
  const out = new Map<string, GEdge[]>();
  const inn = new Map<string, GEdge[]>();
  const existing = new Set<string>();

  LISTED.forEach(([kind, key]) => {
    ((s[key] as KubeObject[] | null) ?? []).forEach(o => {
      const ref = { kind, namespace: o.metadata.namespace, name: o.metadata.name };
      const id = refId(ref);
      existing.add(id);
      nodes.set(id, { ...ref, id, missing: false, unverified: false, optional: false });
    });
  });

  const ensure = (ref: ObjRef, optional: boolean): string => {
    const id = refId(ref);
    const known = nodes.get(id);
    if (known) {
      if (known.missing && !optional) known.optional = false;
      return id;
    }
    const source = KIND_SOURCE[ref.kind];
    const listed = source ? s[source] !== null : false;
    nodes.set(id, { ...ref, id, missing: listed, unverified: !listed, optional });
    return id;
  };

  const seen = new Set<string>();
  const link = (from: string, to: ObjRef, type: EdgeType, detail?: string, optional = false) => {
    const toId = ensure(to, optional);
    const key = `${from}|${toId}|${type}`;
    if (seen.has(key)) return;
    seen.add(key);
    const e: GEdge = { from, to: toId, type, soft: SOFT.has(type), detail };
    out.set(from, [...(out.get(from) ?? []), e]);
    inn.set(toId, [...(inn.get(toId) ?? []), e]);
  };

  // Ownership, for everything that carries ownerReferences.
  LISTED.forEach(([kind, key]) => {
    ((s[key] as KubeObject[] | null) ?? []).forEach(o => {
      const owner =
        o.metadata.ownerReferences?.find(r => r.controller) ?? o.metadata.ownerReferences?.[0];
      if (!owner) return;
      // Owners of kinds we do not list (e.g. a CRD controller) still show, as unverified.
      link(
        refId({ kind, namespace: o.metadata.namespace, name: o.metadata.name }),
        {
          kind: owner.kind,
          namespace: CLUSTER_SCOPED.has(owner.kind) ? undefined : o.metadata.namespace,
          name: owner.name,
        },
        'owned-by'
      );
    });
  });

  const specRefs = (from: string, ns: string | undefined, spec: PodSpec | undefined) => {
    const r = podSpecRefs(spec);
    r.configMaps.forEach(c =>
      link(
        from,
        { kind: 'ConfigMap', namespace: ns, name: c.name },
        c.via.startsWith('env') ? 'env' : 'mounts',
        c.via,
        c.optional
      )
    );
    r.secrets.forEach(c =>
      link(
        from,
        { kind: 'Secret', namespace: ns, name: c.name },
        c.via.startsWith('env') ? 'env' : 'mounts',
        c.via,
        c.optional
      )
    );
    r.pvcs.forEach(name =>
      link(from, { kind: 'PersistentVolumeClaim', namespace: ns, name }, 'mounts')
    );
    (spec?.imagePullSecrets ?? []).forEach(p =>
      link(from, { kind: 'Secret', namespace: ns, name: p.name }, 'pull-secret')
    );
    link(
      from,
      { kind: 'ServiceAccount', namespace: ns, name: spec?.serviceAccountName || 'default' },
      'service-account'
    );
  };

  (s.pods ?? []).forEach(p => {
    const id = refId({ kind: 'Pod', namespace: p.metadata.namespace, name: p.metadata.name });
    specRefs(id, p.metadata.namespace, p.spec);
    if (p.spec.nodeName) link(id, { kind: 'Node', name: p.spec.nodeName }, 'runs-on');
  });

  // Top-level workload templates: references hold even while scaled to zero.
  const templated: Array<[string, Workload[] | null, (w: Workload) => PodTemplate | undefined]> = [
    ['Deployment', s.deployments, w => w.spec?.template],
    ['StatefulSet', s.statefulSets, w => w.spec?.template],
    ['DaemonSet', s.daemonSets, w => w.spec?.template],
    ['CronJob', s.cronJobs, w => w.spec?.jobTemplate?.spec?.template],
  ];
  templated.forEach(([kind, list, tpl]) =>
    (list ?? []).forEach(w =>
      specRefs(
        refId({ kind, namespace: w.metadata.namespace, name: w.metadata.name }),
        w.metadata.namespace,
        tpl(w)?.spec
      )
    )
  );

  // Services select pods.
  const sIdx = serviceIndex(s);
  (s.services ?? []).forEach(svc => {
    const id = refId({
      kind: 'Service',
      namespace: svc.metadata.namespace,
      name: svc.metadata.name,
    });
    selectedPods(svc, sIdx).forEach(p =>
      link(id, { kind: 'Pod', namespace: p.metadata.namespace, name: p.metadata.name }, 'selects')
    );
  });

  // North-south routing.
  allRouteEdges(s).forEach(e => {
    const from = refId({ kind: e.via, namespace: e.viaNamespace, name: e.viaName });
    link(
      from,
      { kind: 'Service', namespace: e.serviceNamespace, name: e.service },
      'routes-to',
      `${e.host}${e.path}`
    );
    if (e.tlsSecret)
      link(from, { kind: 'Secret', namespace: e.viaNamespace, name: e.tlsSecret }, 'tls', e.host);
  });
  (s.ingresses ?? []).forEach(i => {
    if (i.spec?.ingressClassName)
      link(
        refId({ kind: 'Ingress', namespace: i.metadata.namespace, name: i.metadata.name }),
        { kind: 'IngressClass', name: i.spec.ingressClassName },
        'class'
      );
  });
  [
    ...(s.httpRoutes ?? []).map(r => ['HTTPRoute', r] as const),
    ...(s.grpcRoutes ?? []).map(r => ['GRPCRoute', r] as const),
  ].forEach(([kind, r]) => {
    const from = refId({ kind, namespace: r.metadata.namespace, name: r.metadata.name });
    (r.spec?.parentRefs ?? [])
      .filter(p => (p.kind ?? 'Gateway') === 'Gateway')
      .forEach(p =>
        link(
          from,
          { kind: 'Gateway', namespace: p.namespace ?? r.metadata.namespace, name: p.name },
          'attached-to',
          p.sectionName
        )
      );
  });
  (s.gateways ?? []).forEach(g => {
    const from = refId({ kind: 'Gateway', namespace: g.metadata.namespace, name: g.metadata.name });
    if (g.spec?.gatewayClassName)
      link(from, { kind: 'GatewayClass', name: g.spec.gatewayClassName }, 'class');
    (g.spec?.listeners ?? []).forEach(l =>
      (l.tls?.certificateRefs ?? [])
        .filter(c => (c.kind ?? 'Secret') === 'Secret')
        .forEach(c =>
          link(
            from,
            { kind: 'Secret', namespace: c.namespace ?? g.metadata.namespace, name: c.name },
            'tls',
            l.name
          )
        )
    );
  });

  // Storage.
  (s.pvcs ?? []).forEach(c => {
    const from = refId({
      kind: 'PersistentVolumeClaim',
      namespace: c.metadata.namespace,
      name: c.metadata.name,
    });
    if (c.spec?.volumeName)
      link(from, { kind: 'PersistentVolume', name: c.spec.volumeName }, 'bound-to');
    if (c.spec?.storageClassName)
      link(from, { kind: 'StorageClass', name: c.spec.storageClassName }, 'class');
  });
  (s.pvs ?? []).forEach(v => {
    const from = refId({ kind: 'PersistentVolume', name: v.metadata.name });
    if (v.spec?.storageClassName)
      link(from, { kind: 'StorageClass', name: v.spec.storageClassName }, 'class');
    if (v.spec?.csi?.driver)
      link(from, { kind: 'CSIDriver', name: v.spec.csi.driver }, 'csi-driver');
  });

  // cert-manager.
  (s.certificates ?? []).forEach(c => {
    const id = refId({
      kind: 'Certificate',
      namespace: c.metadata.namespace,
      name: c.metadata.name,
    });
    const issuer = c.spec?.issuerRef;
    if (issuer && (!issuer.group || issuer.group === 'cert-manager.io')) {
      const kind = issuer.kind === 'ClusterIssuer' ? 'ClusterIssuer' : 'Issuer';
      link(
        id,
        {
          kind,
          namespace: kind === 'Issuer' ? c.metadata.namespace : undefined,
          name: issuer.name,
        },
        'issued-by'
      );
    }
    if (c.spec?.secretName) {
      const secretId = ensure(
        { kind: 'Secret', namespace: c.metadata.namespace, name: c.spec.secretName },
        false
      );
      // The Secret depends on its Certificate for renewal; issuance creates it.
      const key = `${secretId}|${id}|managed-by`;
      if (!seen.has(key)) {
        seen.add(key);
        const e: GEdge = { from: secretId, to: id, type: 'managed-by', soft: false };
        out.set(secretId, [...(out.get(secretId) ?? []), e]);
        inn.set(id, [...(inn.get(id) ?? []), e]);
        // A Secret that cert-manager has not issued yet is pending, not broken.
        const n = nodes.get(secretId);
        if (n && n.missing) n.optional = true;
      }
    }
  });

  // Autoscaling, disruption budgets and network policies.
  (s.hpas ?? []).forEach(h => {
    const t = h.spec?.scaleTargetRef;
    if (t)
      link(
        refId({
          kind: 'HorizontalPodAutoscaler',
          namespace: h.metadata.namespace,
          name: h.metadata.name,
        }),
        { kind: t.kind, namespace: h.metadata.namespace, name: t.name },
        'targets'
      );
  });

  // Relationships that are not hard dependencies: budgets and policies that select pods.
  const podsByNs = new Map<string, NonNullable<Snapshot['pods']>>();
  (s.pods ?? []).forEach(p => {
    const ns = p.metadata.namespace ?? '';
    podsByNs.set(ns, [...(podsByNs.get(ns) ?? []), p]);
  });
  const selectPods = (
    kind: string,
    o: KubeObject,
    sel: LabelSelector | undefined,
    type: EdgeType
  ) =>
    (podsByNs.get(o.metadata.namespace ?? '') ?? [])
      .filter(p => selectorMatches(sel ?? null, p.metadata.labels))
      .forEach(p =>
        link(
          refId({ kind, namespace: o.metadata.namespace, name: o.metadata.name }),
          { kind: 'Pod', namespace: p.metadata.namespace, name: p.metadata.name },
          type
        )
      );
  (s.pdbs ?? []).forEach(b => selectPods('PodDisruptionBudget', b, b.spec?.selector, 'protects'));
  (s.networkPolicies ?? []).forEach(np =>
    selectPods('NetworkPolicy', np, np.spec?.podSelector ?? {}, 'policy')
  );

  // Releases: what an Argo CD Application or a Flux release manages depends on it (deleting the
  // release prunes its objects). Only objects already in the graph are linked: a release's list
  // can name kinds the toolkit does not read.
  const managed = (
    release: ObjRef,
    refs: Array<{ kind: string; name: string; namespace?: string }>
  ) =>
    refs.forEach(r => {
      const id = refId({
        kind: r.kind,
        namespace: CLUSTER_SCOPED.has(r.kind) ? undefined : r.namespace || undefined,
        name: r.name,
      });
      if (nodes.has(id) && !nodes.get(id)?.missing) link(id, release, 'managed-by', 'release');
    });
  (s.argoApplications ?? []).forEach(a =>
    managed(
      { kind: 'Application', namespace: a.metadata.namespace, name: a.metadata.name },
      a.status?.resources ?? []
    )
  );
  (s.fluxHelmReleases ?? []).forEach(h =>
    managed(
      { kind: 'HelmRelease', namespace: h.metadata.namespace, name: h.metadata.name },
      inventoryRefs(h.status?.inventory) ?? []
    )
  );
  (s.fluxKustomizations ?? []).forEach(k =>
    managed(
      { kind: 'Kustomization', namespace: k.metadata.namespace, name: k.metadata.name },
      inventoryRefs(k.status?.inventory) ?? []
    )
  );

  return { nodes, out, in: inn };
}

/** Breadth-first walk. `reverse` follows incoming edges (impact). */
export function walk(
  g: Graph,
  start: string,
  reverse: boolean,
  maxDepth = Infinity,
  hardOnly = reverse
) {
  const depth = new Map<string, number>([[start, 0]]);
  // Level by level: each frontier is the set of nodes first reached at that distance.
  const expand = (frontier: string[], d: number): void => {
    if (!frontier.length || d >= maxDepth) return;
    const next = frontier.flatMap(id =>
      ((reverse ? g.in.get(id) : g.out.get(id)) ?? [])
        .filter(e => !hardOnly || !e.soft)
        .map(e => (reverse ? e.from : e.to))
        .filter(n => {
          if (depth.has(n)) return false;
          depth.set(n, d + 1);
          return true;
        })
    );
    expand(next, d + 1);
  };
  expand([start], 0);
  depth.delete(start);
  return depth;
}

export interface Impact {
  total: number;
  byKind: Record<string, number>;
  ids: string[];
}

/** Everything that transitively depends on `id` through hard edges. */
export function impactOf(g: Graph, id: string): Impact {
  const hit = walk(g, id, true);
  const ids = [...hit.keys()];
  const byKind = ids.reduce<Record<string, number>>((acc, x) => {
    const k = g.nodes.get(x)?.kind ?? '?';
    return { ...acc, [k]: (acc[k] ?? 0) + 1 };
  }, {});
  return { total: ids.length, byKind, ids };
}

/** References to objects that do not exist. */
export function brokenReferences(
  g: Graph
): Array<Finding & { from: string; to: string; type: EdgeType }> {
  return [...g.nodes.values()]
    .filter(n => n.missing)
    .flatMap(n =>
      (g.in.get(n.id) ?? []).map(e => {
        const from = g.nodes.get(e.from);
        return {
          severity: n.optional ? ('info' as const) : ('error' as const),
          from: e.from,
          to: n.id,
          type: e.type,
          subject: e.from,
          category: 'broken-reference',
          text: `${from?.kind} ${from?.name} ${EDGE_LABEL[e.type]} ${n.kind} ${n.name}${
            e.detail ? ` (${e.detail})` : ''
          }, which does not exist${n.optional ? ' (optional)' : ''}.`,
        };
      })
    );
}

/** Objects of these kinds are expected to be referenced; an unreferenced one may be leftover. */
const ORPHAN_KINDS = ['ConfigMap', 'Secret', 'PersistentVolumeClaim'];
/** Created and consumed by the platform itself, never referenced from a pod spec. */
const SYSTEM_NAMES = ['kube-root-ca.crt', 'istio-ca-root-cert'];
const HELM_RELEASE_PREFIX = 'sh.helm.release.';
/** Platform namespaces: their ConfigMaps and Secrets are read by controllers through the API. */
const SYSTEM_NAMESPACES = ['kube-system', 'kube-public', 'kube-node-lease'];

/**
 * ConfigMaps, Secrets and PVCs that nothing in the snapshot references. Informational only:
 * controllers and applications can read them through the API without any spec reference.
 */
export function unreferenced(g: Graph, s: Snapshot): GNode[] {
  const owned = new Set(
    [...(s.configMaps ?? []), ...(s.secrets ?? []), ...(s.pvcs ?? [])]
      .filter(o => o.metadata.ownerReferences?.length)
      .map(o => o.metadata.uid)
  );
  const uidOf = new Map<string, string | undefined>([
    ...(s.configMaps ?? []).map(
      o => [`ConfigMap/${o.metadata.namespace}/${o.metadata.name}`, o.metadata.uid] as const
    ),
    ...(s.secrets ?? []).map(
      o => [`Secret/${o.metadata.namespace}/${o.metadata.name}`, o.metadata.uid] as const
    ),
    ...(s.pvcs ?? []).map(
      o =>
        [
          `PersistentVolumeClaim/${o.metadata.namespace}/${o.metadata.name}`,
          o.metadata.uid,
        ] as const
    ),
  ]);
  return [...g.nodes.values()].filter(
    n =>
      ORPHAN_KINDS.includes(n.kind) &&
      !n.missing &&
      !n.unverified &&
      !(g.in.get(n.id) ?? []).length &&
      !(g.out.get(n.id) ?? []).some(e => e.type === 'managed-by') &&
      !SYSTEM_NAMES.includes(n.name) &&
      !SYSTEM_NAMESPACES.includes(n.namespace ?? '') &&
      !n.name.startsWith(HELM_RELEASE_PREFIX) &&
      !owned.has(uidOf.get(n.id))
  );
}

export interface Neighbourhood {
  /** Columns from far dependents (left) to far dependencies (right); the focus is in the middle. */
  columns: GNode[][];
  edges: GEdge[];
  truncated: number;
}

/** Dependents up to `depth` on the left, dependencies up to `depth` on the right. */
export function neighbourhood(
  g: Graph,
  id: string,
  depth: number,
  perColumn: number
): Neighbourhood {
  const focus = g.nodes.get(id);
  if (!focus) return { columns: [], edges: [], truncated: 0 };
  const up = walk(g, id, true, depth, false);
  const down = walk(g, id, false, depth, false);
  const level = (m: Map<string, number>, d: number) =>
    [...m.entries()]
      .filter(([, x]) => x === d)
      .map(([n]) => g.nodes.get(n))
      .filter((n): n is GNode => !!n)
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const levels = Array.from({ length: depth }, (_, i) => i + 1);
  const raw = [
    ...[...levels].reverse().map(d => level(up, d)),
    [focus],
    ...levels.map(d => level(down, d)),
  ];
  const truncated = raw.reduce((n, c) => n + Math.max(0, c.length - perColumn), 0);
  const columns = raw.map(c => c.slice(0, perColumn)).filter(c => c.length);
  const shown = new Set(columns.flat().map(n => n.id));
  const edges = [...shown].flatMap(n => (g.out.get(n) ?? []).filter(e => shown.has(e.to)));
  return { columns, edges, truncated };
}
