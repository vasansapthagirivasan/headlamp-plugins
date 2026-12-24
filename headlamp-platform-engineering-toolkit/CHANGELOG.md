# Changelog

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
