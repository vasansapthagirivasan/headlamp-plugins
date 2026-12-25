# Changelog

## 0.3.0

### Pod Inspector layout

- The layout is now decided from the width the page actually has, not from viewport
  breakpoints. This fixes the Incoming and Outgoing lanes overlapping Diagnostics and the Pod
  summary when the Headlamp sidebar or the pod list took space.
- The architecture diagram gets space first:
  - The pod list collapses to a rail when keeping it open would squeeze the diagram. The choice
    is remembered per browser.
  - Diagnostics and the Pod summary keep a dedicated right-hand column whenever the three-lane
    diagram still fits next to them. Otherwise they move below it, side by side.
  - This page may use up to 2560 px.

### Pod architecture diagram

- **Drawn connectors**, each with its evidence:
  - Service port → the container port it resolves to: blue with an arrow. Not ready or an
    undeclared port: amber. A missing port name, or an endpoint without the port: red dashed,
    ending at the Pod edge.
  - hostPort / hostNetwork exposure from the node.
  - Outgoing: from the container whose environment names the target (orange dashed). NetworkPolicy
    egress rules start at the Pod (violet dotted).
  - Volume mounts from container to volume: teal, dashed when read-only.
  - The diagram and its legend say that the lines are configuration and EndpointSlice state,
    never observed traffic.
- **Trace**: hover or click any Service, port, container, volume or target. Its connections
  light up and everything else dims. A click pins the trace.
- Port sockets on every container card list the Service ports that reach them, or show
  "not exposed".
- A startup strip shows init → native sidecars → app (+ debug), with ready counts and restarts.
  Init containers are numbered.
- Groups collapse, and small init and sidecar groups share a row.
- Container cards expand and collapse. Above 6 containers they start collapsed, except up to 4
  containers with problems. An expanded card spans two compact columns. Expand all, collapse
  all, and a container filter are available.
- A volume strip shows each volume's type, source, RO / RW / mixed access, whether containers
  share it, and missing sources. The service-account token volume is hidden by default (toggle).
- Above 14 mounts, mount lines show only for the traced item (toggle).
- Below 860 px the diagram stacks: incoming → Pod → outgoing.

## 0.2.0

### Release Management (new module)

- **Releases** page that brings the ArgoCD plugin's Release and Release-inventory functionality
  into the toolkit. It no longer needs Argo CD: it reads every release source the cluster has.
  - Argo CD Applications: sync history, versions labelled as chart, tag, commit or branch (the
    same rules as the ArgoCD plugin), failed syncs, managed resources, release-notes links.
  - Flux HelmReleases and Kustomizations.
  - Helm releases installed with the Helm CLI or k3s HelmChart.
  - Native Deployment / StatefulSet / DaemonSet rollouts, from ReplicaSets and
    ControllerRevisions.
- Dashboard cards, source availability, a chronological timeline across sources, and filters.
- Per release:
  - a summary of what is deployed (versions, chart, app version, Git repository, path, ref and
    commit links, images, change-cause);
  - revision history;
  - **comparison of any two revisions**: versions, container images, exact Pod-template field
    changes, and rendered-manifest changes per object (added / removed / changed fields);
  - workload rollouts of managed releases;
  - resources and Pods, with links to the Pod Inspector and Service Topology;
  - events.
- Helm records are decoded in the browser on demand. Helm values are dropped as the response
  arrives, and Secret values inside manifests are compared only by fingerprint. This can be
  turned off in settings.
- Sources that are not installed or not readable are named as such and never shown as "no
  releases".

### Pod Inspector

- Container explorer for Pods with many containers: search, role filters, problems-only,
  collapsible rows (collapsed by default above 6 containers), expand / collapse all, and a full
  per-container detail view. Each container shows image, runtime, ports and the Services that
  reach them, mounts, probes, resources, effective security context, environment sources (values
  never shown), command and hooks. The architecture view switches to compact tiles for large
  Pods.
- **Ports & Exposure** shows the full chain from external address / NodePort through Service
  port, targetPort and container port to the EndpointSlice state. The evidence layers stay
  separate: declared, configured, verified endpoint, and observed traffic (always reported as
  not available).
- **Volumes** maps volumes to containers (by volume or by container):
  - mount path and read-only / read-write, with the reason a mount is read-only;
  - subPath, subPathExpr and propagation;
  - full source details: items, mode, projected sources, claim → PV → class;
  - missing or unverified objects, and mounts hidden under other mounts.
- **Diagnostics** are classified as confirmed failures, potential risks, observations, or
  unknown. Exit codes are explained without guessing: 137 is reported as SIGKILL with the cause
  unknown, and only the runtime's `OOMKilled` reason is reported as an OOM kill.
- **Image intelligence**: registry (implied or explicit), repository, tag, pinned digest, running
  digest, imageID, pull policy (and whether it was defaulted), mutable-tag and digest-mismatch
  checks.
- **Security**:
  - Pod Security Standards evaluation (baseline / restricted) against the namespace's PSA labels;
  - host namespaces, user namespace, sysctls, runtime class;
  - ServiceAccount token (mounted, lifetime, which containers);
  - effective per-container context, including capabilities, AppArmor and SELinux.
- **Lifecycle**: Pod conditions, current state per container, current and previous termination
  with exit-code meaning and run time, hooks, restart policy, and per-container events.
- **DNS & Policy**:
  - predicted resolv.conf (marked where the API cannot know), stable FQDN and subdomain checks,
    and DNS egress evaluated against NetworkPolicies;
  - which Pods may reach each declared port;
  - which Services the Pod may reach.

### Other

- Settings: cluster DNS domain, and decoding of Helm records.
- RBAC: `controllerrevisions`, Argo CD `applications`, Flux `helmreleases`, `kustomizations` and
  `gitrepositories` (all optional APIs are discovery-aware).
- Overview: release status per module.

## 0.1.0

First release.

- **Overview**: live status per module and a ranked list of findings across the cluster.
- **Pod Inspector**: Pod architecture with incoming routing (Ingress / Gateway route → Service,
  endpoint readiness), init containers in order, native sidecars, app and ephemeral containers,
  ports, probes, usage against requests and limits, volumes and mounts, effective security
  context, events and diagnostics.
- **Service Topology**: Route → Service → EndpointSlice → Pod → Node graph, per-Pod
  `targetPort` resolution (named ports), endpoint table and findings.
- **Network Explorer**: Ingress and Gateway API routes with backend health and controller status,
  Gateway listeners, NetworkPolicy posture and plain-language rules, a static connectivity check,
  a host-port / NodePort heatmap with conflict detection, and DNS behaviour.
- **Dependency Map**: relationship graph from any object, transitive impact analysis, broken
  references (RBAC-aware), unreferenced ConfigMaps / Secrets / PVCs.
- **Intent & Drift**: desired vs actual, stalled rollouts, old revisions, controller lag,
  HPA-owned replicas, drift from the last `kubectl apply`.
- **Storage & PVCs**: claim / volume / class / CSI views, provisioning failures, Multi-Attach,
  blocked resizes, missing claims, mount map, optional kubelet volume usage.
- **Certificates**: TLS Secrets parsed in the browser (private key never kept), cert-manager
  Certificates and Issuers, hosts not covered by the certificate, renewal-aware expiry.
- **Topology & Placement**: zones, racks and nodes, replica placement, scheduler-equivalent
  eligibility, spread skew and single-node findings.
- Least-privilege RBAC with optional Secret and kubelet-stats roles (`deploy/rbac.yaml`).
