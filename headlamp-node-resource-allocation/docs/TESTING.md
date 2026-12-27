# Testing

## Unit tests

`npm run check` runs formatting, the TypeScript compiler, ESLint (0 warnings) and Vitest.
Model code is pure and tested with small manifest builders (`src/model/testFixtures.ts`).

| Suite                    | Covers                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `quantity.test.ts`       | CPU and memory units, decimal / binary suffixes, exponents, malformed input                              |
| `podResources.test.ts`   | init / sidecar peak, overhead, pod-level resources, in-place resize                                      |
| `aggregate.test.ts`      | allocatable denominators, terminal Pods ignored, partial metrics                                         |
| `storage.test.ts`        | kubelet statfs as reported, shared vs separate image filesystem, ephemeral usage (measured 0 vs unknown), ephemeral requests and limits, units (Ki, Mi, Gi, plain bytes), empty cluster, 500 nodes × 15,000 Pods |
| `insights.test.ts`       | Pod IP headroom (IPv4 / IPv6 / no podCIDR, hostNetwork), host ports, network agents, IP-exhaustion events, bottleneck and stranded capacity, free blocks, memory overcommit, ephemeral risk, network rates and counter resets, PIDs, group-by on GKE / AKS without zones / EKS + Karpenter / bare metal / custom labels, verdict and attention ranking, node composition |
| `layout.test.ts`         | measured-width layout (`twoColumns`, `cardColumns`)                                                      |
| `pending*`, `scheduling` | scheduler message parsing (including insufficient ephemeral storage), pre-check, closest nodes            |
| others                   | capacity planner, right-sizing, risks, workloads                                                         |

`thresholds.test.ts` is skipped until `levelFor()` in `src/model/thresholds.ts` is implemented.

## Lab scenarios (v0.5.0)

Lab: a 2-node k3s 1.36 cluster (control-plane + worker) with metrics-server and an in-cluster
Headlamp. Fixtures in namespace `nra-storage`:

| Fixture                 | Checks                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `log-writer` (2 replicas, 300 MiB emptyDir + 100 MiB layer, eph request 1 Gi / limit 2 Gi) | ephemeral usage from the kubelet, request / limit percentages |
| `build-cache` (eph request 4 Gi / limit 12 Gi) | ephemeral limits overcommit, limits vs free disk                 |
| `scratch-near-limit` (writes 860 MiB of a 1 Gi limit) | near-limit list (84%), Needs attention                     |
| `edge-proxy` (hostPort 18080)  | host ports on the node page                                                       |
| `too-much-scratch` (500 Gi eph request, Pending) | "insufficient ephemeral storage", closest-node shortfall, free blocks |
| node labels `node.kubernetes.io/pool`, single-value zone | group-by auto-pick of node pool                                    |
| temporary `calico-node` DaemonSet failing readiness (removed after the test) | "network agent not Ready" in Needs attention and Reliability |

Checked against the kubelet and `kubectl` output:

- worker ephemeral: 5.00 GiB requested, 15 GiB limits, of 26.6 GiB allocatable; cluster limits
  17 GiB (31.9%); node disk 28.0 GiB from 30,083,776,512 bytes; Pod IPs 2 × 254.
- Every page at 1920×1080, 1600×1000, 1536×864, 1366×768, 1024×768 and 375×812: no page-level
  horizontal scroll, no clipped text without a tooltip, no overlapping cards (measured in the
  DOM).
- Plugin requests all return 200; the console shows only Headlamp's own API-discovery 404s.
- Kubelet stats: one shared round per interval (2 requests for 2 nodes), reused across pages.
- Restricted RBAC: Headlamp's account bound to the read-only role without `nodes/proxy` → one
  banner naming the permission, ephemeral requests and limits still shown, usage and disk
  "not measured", no other panel affected. Storage stats turned off in settings → no kubelet
  requests at all.

## Known limitations

- Network throughput needs two kubelet rounds before it appears, and is an average over the
  interval; there is no "% of network" (link speed is unknown to Kubernetes).
- Pod IP headroom is only shown when the network plugin uses `spec.podCIDRs`.
- The network-agent check knows common plugins by DaemonSet name; built-in or unknown plugins
  show "not found".
- `nodes/proxy` grants more than this plugin uses (see the README); without it the storage and
  network figures are unavailable.
- Pod IP exhaustion events could not be reproduced in the lab; the parser is unit-tested with the
  host-local IPAM message and rejects unrelated sandbox failures.
