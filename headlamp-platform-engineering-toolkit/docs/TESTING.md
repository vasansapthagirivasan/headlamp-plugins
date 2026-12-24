# Testing

## Automated

```bash
npm run check   # icons, prettier --check, tsc, eslint (0 warnings), vitest
```

| Suite                 | Covers                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `foundation.test.ts`  | Selector semantics, Service topology and named `targetPort`, Ingress / HTTPRoute edges, owner chains, relationship graph, impact, broken vs unverified references, Secret value stripping. |
| `pods.test.ts`        | Init / native sidecar / app / ephemeral containers, states and last termination, mounts and usage, probes, image references, security findings, NetworkPolicy evaluation, env-inferred targets. |
| `network.test.ts`     | hostPort / hostNetwork / NodePort conflicts, DNS behaviour, Gateway status.                                                                                                          |
| `intent.test.ts`      | In sync, old revisions and controller lag, last-applied drift (HPA-aware), degraded workloads, neighbourhood layout, unreferenced objects.                                           |
| `storage.test.ts`     | Missing StorageClass, WaitForFirstConsumer, Multi-Attach, blocked resize, missing claims (RBAC-aware), Released volumes, default-class and CSI findings.                             |
| `certs.test.ts`       | DER parsing of real OpenSSL certificates (RSA and ECDSA, SANs including IP), bundles, wildcard matching, uncovered hosts, renewal-aware expiry, missing issuers and TLS Secrets.      |
| `topology.test.ts`    | Zone / rack grouping, tolerations, node selector and affinity eligibility, single-node replicas, skew over eligible domains.                                                         |
| `scale.test.ts`       | 100 nodes, 10,000 Pods, 2,000 Services: graph, impact, Services, routes, intent, storage and placement within budget.                                                                |
| `quantity.test.ts`    | Kubernetes quantity parsing and formatting.                                                                                                                                          |

## Lab validation

Each module was checked against a real cluster (k3s 1.36, Traefik with the Gateway API provider,
cert-manager, metrics-server). The cluster ran these fixtures:

| Scenario                                                                                         | Module(s)                               |
| ------------------------------------------------------------------------------------------------ | --------------------------------------- |
| Deployment with an init container, a native sidecar, two app containers, named ports, probes, env from Secret / optional ConfigMap | Pod Inspector, Dependency Map |
| StatefulSet with a PVC template, plus an ephemeral debug container added later                    | Pod Inspector, Storage                  |
| Service whose named `targetPort` exists on no Pod (the endpoint controller still marks Pods ready) | Service Topology                        |
| Service with a selector matching nothing; ExternalName and headless Services; NodePort           | Service Topology, Network               |
| Ingress with TLS; Ingress to a missing Service with an expired self-signed certificate           | Network, Certificates, Dependency Map   |
| Gateway with HTTP and HTTPS listeners; HTTPRoute with weighted backends, one missing             | Network, Certificates                   |
| Default-deny ingress, namespace-label allow rule, Pod-label allow rule, egress policy with CIDR exception | Network (connectivity check verified allowed and denied) |
| Deployment needing a Secret that does not exist (CreateContainerConfigError), privileged, hostPort | Pod Inspector, Intent, Network          |
| Scaled-to-zero Deployment mounting a missing ConfigMap                                           | Dependency Map                          |
| PVC with a non-existent StorageClass (ProvisioningFailed events), unconsumed WaitForFirstConsumer PVC | Storage                             |
| Rollout stuck on a non-existent image with `maxUnavailable: 0` (two revisions live)               | Intent & Drift                          |
| Live image different from `kubectl.kubernetes.io/last-applied-configuration`, HPA-owned replicas | Intent & Drift                          |
| cert-manager self-signed and CA ClusterIssuers, a 1 h Certificate, a Certificate whose issuer does not exist | Certificates                 |
| Zone and rack labels, plus two **simulated** Node objects (no kubelet, so NotReady; one tainted) | Topology & Placement                    |
| A ServiceAccount bound only to `headlamp-platform-toolkit-viewer` (impersonated): every required path allowed, only the optional Secret / kubelet paths denied | RBAC |

### Reproducing

1. Run `npm run build` and copy `dist/` to Headlamp's plugin directory, or install a release
   tarball.
2. Apply fixtures like the ones above.
3. Open **Platform Toolkit** in the sidebar.

Every module shows the time of its oldest data and a Refresh button. The banner lists anything
that could not be read.

## Known limitations

- Connectivity checks evaluate NetworkPolicy objects only: CNI-specific policies (Cilium,
  Calico, Antrea CRDs) and actual enforcement are not visible.
- Pod (anti-)affinity is evaluated for replicas that are already placed, not for scheduling
  predictions. Volume topology and resource fit are not part of topology eligibility.
- Outgoing relationships are inferred from environment-variable values only. Config files and
  service meshes are not parsed.
- Volume usage needs `nodes/proxy` and works only where the kubelet summary API is available.
- Last-applied drift needs the `kubectl.kubernetes.io/last-applied-configuration` annotation.
  Server-side apply and Helm do not write it.
- The Secret certificate chain is checked by subject and issuer names. Signatures are not
  verified in the browser.
