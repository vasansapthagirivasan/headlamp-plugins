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
                      PodArchitecture, Connectors, responsive, ResourceMeter, EventsTimeline,
                      SettingsDialog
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

| File                  | Responsibility                                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `labels.ts`           | Label-selector semantics (`In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt`, `Lt`). An empty LabelSelector matches all. An empty Service selector matches none.                                    |
| `owners.ts`           | Controller chains (Pod → ReplicaSet → Deployment, Pod → Job → CronJob), workload templates.                                                                                                    |
| `graph.ts`            | Relationship engine (below), broken references, unreferenced objects, neighbourhood layout.                                                                                                    |
| `services.ts`         | Service → Pods (selector), EndpointSlice endpoints, `targetPort` resolution per Pod, findings.                                                                                                 |
| `routing.ts`          | Ingress rules and HTTPRoute / GRPCRoute backends as route edges, Gateway listener status.                                                                                                      |
| `netpol.ts`           | NetworkPolicy isolation, plain-language rules, static connectivity evaluation, namespace posture, IPv4 CIDR matching.                                                                          |
| `podArch.ts`          | Pod architecture: container roles, states, probes, ports, mounts, usage, effective security context, diagnostics.                                                                              |
| `podTraffic.ts`       | Incoming paths (Route → Service → endpoint) and outgoing targets (env-inferred, policy).                                                                                                       |
| `exposure.ts`         | hostPort / hostNetwork / NodePort bindings and conflicts, effective DNS policy.                                                                                                                |
| `intent.ts`           | Desired vs actual, revisions, controller lag, HPA, last-applied drift.                                                                                                                         |
| `storage.ts`          | PVC / PV / StorageClass / CSI views and failure modes, mount map.                                                                                                                              |
| `x509.ts`             | Dependency-free DER / PEM parser for public certificates, RFC 6125 host matching.                                                                                                              |
| `certs.ts`            | TLS Secret, cert-manager Certificate and Issuer views, usage by Ingress / Gateway, renewal-aware expiry.                                                                                       |
| `topology.ts`         | Zone / rack / node domains, scheduler-equivalent eligibility, spread skew, placement findings.                                                                                                 |
| `images.ts`           | Image references: registry (implied Docker Hub), repository, tag, spec digest, running digest from `status.imageID`, defaulted pull policy.                                                    |
| `lifecycle.ts`        | Exit-code meaning with certainty (reported / possible / unknown), terminations and run time, hooks, restart policy, per-container events.                                                      |
| `podPorts.ts`         | External / NodePort → Service port → targetPort → container port → EndpointSlice state, with declared / configured / verified kept apart.                                                      |
| `podVolumes.ts`       | Container ↔ volume mapping: access mode and why, subPath(Expr), propagation, source details, missing vs unverified, shadowed mounts.                                                           |
| `podSecurity.ts`      | Pod Security Standards (baseline / restricted) from the spec, namespace PSA labels, effective contexts, ServiceAccount token.                                                                  |
| `podNetwork.ts`       | Predicted resolver configuration, Pod DNS names, DNS egress evaluation, who may reach each port, which Services the Pod may reach.                                                             |
| `podDiagram.ts`       | The architecture diagram as data: anchors (Service port, container port, container, group, Pod, volume, target), connectors with fallback anchors and evidence, focus tracing, startup stages. |
| `diagnostics.ts`      | Four diagnosis classes: confirmed failure, potential risk, observation, unknown, each with its evidence.                                                                                       |
| `release/adapters.ts` | Release sources → one model: Argo CD history, Flux HelmRelease / Kustomization, Helm storage labels, ReplicaSet / ControllerRevision revisions.                                                |
| `release/helm.ts`     | In-browser decoding of Helm records (base64 + gzip), keeping chart metadata and redacted manifest objects only.                                                                                |
| `release/diff.ts`     | Field-level object diff with keyed lists and server-noise filtering.                                                                                                                           |
| `release/releases.ts` | Release list without duplicates, workload ownership, revision comparison, timeline, dashboard figures.                                                                                         |

### Relationship engine

`buildGraph(snapshot)` creates one node per object and one edge per relationship. Each edge
points from the **dependent** to its **dependency**:

| Edge                                        | Example                                                                                                             | Hard? |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----- |
| `owned-by`                                  | Pod → ReplicaSet → Deployment                                                                                       | yes   |
| `selects`                                   | Service → Pod                                                                                                       | yes   |
| `routes-to`                                 | Ingress / HTTPRoute → Service                                                                                       | yes   |
| `attached-to`                               | HTTPRoute → Gateway                                                                                                 | yes   |
| `tls`                                       | Ingress / Gateway → Secret                                                                                          | yes   |
| `mounts`, `env`                             | Pod / workload template → ConfigMap, Secret, PVC                                                                    | yes   |
| `service-account`, `pull-secret`, `runs-on` | Pod → ServiceAccount, Secret, Node                                                                                  | yes   |
| `bound-to`, `class`, `csi-driver`           | PVC → PV → StorageClass, PV → CSIDriver                                                                             | yes   |
| `issued-by`, `managed-by`                   | Certificate → Issuer, Secret → Certificate, managed object → Argo CD Application / Flux HelmRelease / Kustomization | yes   |
| `targets`                                   | HPA → workload                                                                                                      | yes   |
| `protects`, `policy`                        | PDB / NetworkPolicy → Pod                                                                                           | soft  |

- **Dependencies** of X are a forward breadth-first walk from X.
- **Impact** of X is a reverse walk over hard edges.
- A reference to an absent object becomes a node with `missing: true`, but only if its kind was
  listed. Otherwise it is `unverified`.
- Optional references (`optional: true`) are reported as information.
- Workload templates are linked too, so references still show while a workload is scaled to zero.

At 10,000 Pods the graph has about 14,000 nodes and builds in about 0.3 s (see
`model/scale.test.ts`).

### One graph across Pods, Services, workloads, PVCs, certificates, policies and releases

The relationship engine already holds one graph for the whole cluster. Every module filters
the same nodes and edges, so a unified view needs no second engine:

- Pods, Services, Deployments / StatefulSets / DaemonSets / Jobs, PVC → PV → StorageClass,
  Ingress / Gateway routes, Certificates → Issuers → Secrets and NetworkPolicies are first-class
  nodes. NetworkPolicy and PDB edges are soft, so they show in the graph but do not count in
  impact.
- 0.2.0 adds Argo CD Applications, Flux HelmReleases and Kustomizations as nodes. Every object
  the release reports managing gets a `managed-by` edge to it. The impact of an Application is
  then everything it would prune, down to the Pods.
- The engine is limited to what objects declare. Helm CLI releases are not nodes, because a Helm
  release is not an API object; the Releases page links its objects by the `meta.helm.sh`
  annotations instead. Observed traffic is not part of the graph.
- Scale: the graph is built once per snapshot (about 0.3 s at 10,000 Pods), and each view is a
  bounded walk from one focus object. A whole-cluster picture is not rendered: at that size it
  stops being readable. The Dependency Map shows the neighbourhood of any object, including a
  release, at a chosen depth.

## Release Management

The Releases page reuses the ArgoCD plugin's release logic and adapts it to the toolkit's
snapshot model:

| From the ArgoCD plugin                                                                                                 | In the toolkit                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `model/releases.ts`: source versions (chart / tag / commit / branch), deployment history, changes, release-notes links | `release/adapters.ts` `sourceVersion`, `argoRelease`, `releaseNoteLinks` (same rules)                             |
| `model/git.ts`: commit and compare links                                                                               | `release/git.ts` (known hosts only; no settings-defined hosts)                                                    |
| `inventory/model/release.ts`: HelmRelease status, facts, rendered objects                                              | `release/adapters.ts` `fluxStatus`, `fluxHelmRelease`, `inventoryRefs`                                            |
| Releases page reads Argo CD Applications only                                                                          | Any release source: Argo CD, Flux, Helm storage records, native rollouts. A missing source is reported as unknown |
| Live versions from the application's resource tree                                                                     | Exact Pod-template diffs from ReplicaSets / ControllerRevisions, plus manifest diffs from decoded Helm records    |

Each source records different things, and the page says which:

| Source                               | History                                       | Versions                      | Images per revision | Config / manifest diff                 |
| ------------------------------------ | --------------------------------------------- | ----------------------------- | ------------------- | -------------------------------------- |
| Argo CD Application                  | last 10 successful syncs                      | chart / tag / commit          | no                  | no (manifests live in the repo-server) |
| Flux HelmRelease                     | last 5 Helm releases                          | chart + app version           | no                  | yes, when the Helm record is decoded   |
| Flux Kustomization                   | last applied / attempted (+ `status.history`) | tag / commit                  | no                  | no                                     |
| Helm storage record                  | one record per revision                       | chart + app version (decoded) | no                  | yes, when decoded                      |
| Deployment / StatefulSet / DaemonSet | `revisionHistoryLimit`                        | revision + images             | yes                 | exact Pod-template diff                |

Managed workloads are linked to their parent release. The parent shows the workloads' exact
rollout diffs, so an Argo CD commit change can be read together with the image change it
caused.

### Visualisation

`LayeredGraph` is a deterministic column layout in plain SVG. It has no force simulation and no
graph library. The picture is stable between refreshes, renders in one pass, and adds nothing to
the bundle. Columns are capped (an overflow box shows the rest) to stay readable on large
clusters.

### Pod architecture diagram

The diagram is HTML cards with an SVG layer of connectors underneath them (`Connectors.tsx`).

- `podDiagram.ts` decides what connects to what. Every connector lists its anchors most
  specific first, for example: container port socket → container card → role group → Pod. A
  connector therefore still lands somewhere sensible when its card is collapsed or filtered out.
  A Service port whose `targetPort` resolves to no declared port ends at the Pod edge. It never
  ends at a guessed container.
- Cards register their anchors with `useAnchor(id)`. The layer measures them relative to its own
  box and draws cubic curves. It re-measures on any resize (the box, a card expanding, a group
  collapsing). Client rects are divided by the box's scale, so the curves stay correct inside
  transformed containers.
- Stacking: lane backgrounds, then the curves (`z-index 1`), then the cards (`z-index 2`).
  Curves pass under cards, so they never cover text.
- Hover or click traces an anchor: the connectors whose focus keys contain it, plus their
  anchors, are lit. Everything else dims.
- Layout decisions use measured widths (`responsive.ts`), not viewport breakpoints. The Headlamp
  sidebar, the pod list and the side column all take space that breakpoints cannot see.
  - Below 860 px the diagram stacks (incoming → Pod → outgoing). Cross-lane connectors are then
    left out, and the port rows still name the Services.
  - The page keeps the pod list open only while the main column stays at least 1120 px wide.
    Otherwise the list becomes a rail.
  - Diagnostics and the Pod summary keep their right-hand column while the three-lane diagram
    still fits next to them. Otherwise they move below it.

## Failure handling

| Condition                                   | Behaviour                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| No permission for a list                    | Banner lists what could not be read and why. Dependent references become "not verified".                |
| API group not served (CRD missing)          | Info banner ("not installed here"). The module shows an explanation instead of an error.                |
| Metrics API missing                         | Usage shows `N/A`. Requests and limits still render.                                                    |
| Request fails after earlier success         | Last good data stays on screen, marked stale in the banner.                                             |
| TLS Secret reading disabled                 | Certificates module falls back to cert-manager status.                                                  |
| Helm record decoding disabled or forbidden  | Helm revisions show number, status and time from labels; comparisons say why manifests are unavailable. |
| Release source not installed / not readable | The source strip and a banner name it. Its releases are never reported as "none".                       |
| Object deleted while selected               | "not found" state with a hint. The rest of the page keeps working.                                      |
