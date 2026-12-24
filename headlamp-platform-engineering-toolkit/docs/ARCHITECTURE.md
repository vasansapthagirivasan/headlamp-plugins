# Architecture

## Principles

1. **Read-only, no backend.** Every request is a `GET` sent through Headlamp's authenticated
   proxy (`ApiProxy.request`) with the user's credentials. The plugin has no service account,
   no server component and no write calls.
2. **Unknown is not empty.** A list that cannot be read (RBAC, error, still loading) is `null` in
   the snapshot, never `[]`. Models then say "not verified" instead of "missing". An API group
   that is not served (no Gateway API, no cert-manager) counts as known-empty.
3. **Evidence is labelled.** Configured relationships (specs), observed state (controller
   status) and inferred hints (environment variables) are kept apart in the models and drawn
   differently in the UI.
4. **Models are pure.** All logic lives in `src/model/*` as plain functions of a `Snapshot`. They
   run unit-tested in Node, and every module computes from the same data.

## Layers

```
src/
  api/
    sources.ts        registry of every list (path, API group, metadata-only, transform)
    usePolled.ts      shared poll cache: stale-while-revalidate, de-duplicated, pauses when hidden
    useResources.ts   discovery (/apis), RBAC / CRD-aware list state
    useSnapshot.ts    a module's Snapshot from the shared cache
    useObjectEvents.ts per-object events (fieldSelector)
  model/              pure logic (see below), unit-tested
  components/         shared UI: PageHeader + module tabs, Panel, StatTile, LayeredGraph,
                      PodArchitecture, ResourceMeter, EventsTimeline, SettingsDialog
  pages/              one page per module
```

### Data flow

```
sources.ts ──► usePolled (one request per source, shared cache) ──► useResources (status:
ok · loading · forbidden · not-installed · error) ──► useSnapshot (Snapshot, null = unknown)
──► model functions ──► page components
```

- Lists use `resourceVersion=0`, so the API server answers from its watch cache.
- ConfigMaps, generic Secrets and ServiceAccounts are requested with
  `Accept: application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1`. The API server then
  returns names, labels and owners only.
- `kubernetes.io/tls` Secrets go through `stripSecretValues` before they are cached. Only
  `tls.crt`, `ca.crt` and the key names are kept.
- Several hook instances that ask for the same key share one in-flight request. On mount, data
  younger than half the refresh interval is reused without a new request.

## Models

| File                      | Responsibility                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `labels.ts`               | Label-selector semantics (`In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt`, `Lt`). An empty LabelSelector matches all. An empty Service selector matches none. |
| `owners.ts`               | Controller chains (Pod → ReplicaSet → Deployment, Pod → Job → CronJob), workload templates.                                                          |
| `graph.ts`                | Relationship engine (below), broken references, unreferenced objects, neighbourhood layout.                                                         |
| `services.ts`             | Service → Pods (selector), EndpointSlice endpoints, `targetPort` resolution per Pod, findings.                                                       |
| `routing.ts`              | Ingress rules and HTTPRoute / GRPCRoute backends as route edges, Gateway listener status.                                                           |
| `netpol.ts`               | NetworkPolicy isolation, plain-language rules, static connectivity evaluation, namespace posture, IPv4 CIDR matching.                                |
| `podArch.ts`              | Pod architecture: container roles, states, probes, ports, mounts, usage, effective security context, diagnostics.                                   |
| `podTraffic.ts`           | Incoming paths (Route → Service → endpoint) and outgoing targets (env-inferred, policy).                                                            |
| `exposure.ts`             | hostPort / hostNetwork / NodePort bindings and conflicts, effective DNS policy.                                                                     |
| `intent.ts`               | Desired vs actual, revisions, controller lag, HPA, last-applied drift.                                                                              |
| `storage.ts`              | PVC / PV / StorageClass / CSI views and failure modes, mount map.                                                                                   |
| `x509.ts`                 | Dependency-free DER / PEM parser for public certificates, RFC 6125 host matching.                                                                   |
| `certs.ts`                | TLS Secret, cert-manager Certificate and Issuer views, usage by Ingress / Gateway, renewal-aware expiry.                                             |
| `topology.ts`             | Zone / rack / node domains, scheduler-equivalent eligibility, spread skew, placement findings.                                                      |

### Relationship engine

`buildGraph(snapshot)` creates one node per object and one edge per relationship. Each edge
points from the **dependent** to its **dependency**:

| Edge                | Example                                 | Hard? |
| ------------------- | --------------------------------------- | ----- |
| `owned-by`          | Pod → ReplicaSet → Deployment           | yes   |
| `selects`           | Service → Pod                           | yes   |
| `routes-to`         | Ingress / HTTPRoute → Service           | yes   |
| `attached-to`       | HTTPRoute → Gateway                     | yes   |
| `tls`               | Ingress / Gateway → Secret              | yes   |
| `mounts`, `env`     | Pod / workload template → ConfigMap, Secret, PVC | yes |
| `service-account`, `pull-secret`, `runs-on` | Pod → ServiceAccount, Secret, Node | yes |
| `bound-to`, `class`, `csi-driver` | PVC → PV → StorageClass, PV → CSIDriver | yes |
| `issued-by`, `managed-by` | Certificate → Issuer, Secret → Certificate | yes |
| `targets`           | HPA → workload                          | yes   |
| `protects`, `policy`| PDB / NetworkPolicy → Pod               | soft  |

- **Dependencies** of X are a forward breadth-first walk from X.
- **Impact** of X is a reverse walk over hard edges.
- A reference to an absent object becomes a node with `missing: true`, but only if its kind was
  listed. Otherwise it is `unverified`.
- Optional references (`optional: true`) are reported as information.
- Workload templates are linked too, so references still show while a workload is scaled to zero.

At 10,000 Pods the graph has about 14,000 nodes and builds in about 0.3 s (see
`model/scale.test.ts`).

### Visualisation

`LayeredGraph` is a deterministic column layout in plain SVG. It has no force simulation and no
graph library. The picture is stable between refreshes, renders in one pass, and adds nothing to
the bundle. Columns are capped (an overflow box shows the rest) to stay readable on large
clusters.

## Failure handling

| Condition                       | Behaviour                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| No permission for a list        | Banner lists what could not be read and why. Dependent references become "not verified".          |
| API group not served (CRD missing) | Info banner ("not installed here"). The module shows an explanation instead of an error.       |
| Metrics API missing             | Usage shows `N/A`. Requests and limits still render.                                              |
| Request fails after earlier success | Last good data stays on screen, marked stale in the banner.                                   |
| TLS Secret reading disabled     | Certificates module falls back to cert-manager status.                                            |
| Object deleted while selected   | "not found" state with a hint. The rest of the page keeps working.                                |
