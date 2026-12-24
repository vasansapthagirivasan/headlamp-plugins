# Node Resource Allocation for Headlamp

See what your nodes have **promised** (requests), what they **cap** (limits) and what is **really
used** — per cluster, per node, per workload — and why Pending pods are not scheduling. Read-only,
no backend, no agents: everything comes from the Kubernetes API and metrics-server with the
signed-in user's own permissions.

![Dashboard](docs/screenshots/dashboard.jpg)

## What it shows

| Page             | Answers                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nodes**        | How full is the cluster by requests vs. real usage? Which nodes are hot, cordoned, under pressure or out of pod slots? Free capacity counts only nodes a Pod can actually land on.                                                          |
| **Node detail**  | Every pod and workload on one node, QoS mix, pod slots, taints, and extended resources (GPUs, hugepages, ephemeral-storage).                                                                                                                |
| **Workloads**    | Requests vs. usage, provisioning class and health per Deployment, StatefulSet, DaemonSet, Job, CronJob and standalone Pod. A side panel shows pods, events, HPA and PDB.                                                                    |
| **Capacity**     | How many more replicas of a workload (or a custom size) fit, on which nodes, and which resource runs out first; fragmentation; breakdown by node pool, zone, instance type and role.                                                        |
| **Reliability**  | OOMKilled and restarting containers, eviction exposure (ranked like the kubelet does), containers at a limit, evictions, unhealthy workloads, node readiness and HPA problems.                                                              |
| **Pending Pods** | Pending pods grouped by the scheduler's reason, a plain-language "why can't this Pod schedule?", PVC status, every scheduling constraint, and a per-node pre-check of the filters that can be evaluated exactly.                            |
| **Right-Sizing** | With Prometheus or VictoriaMetrics: per-container request recommendations from 1–30 days of history (P95 CPU, peak memory, CFS throttling) with a confidence level. Without it: what the current snapshot can say, and no numbers to apply. |
| **Trends**       | With Prometheus or VictoriaMetrics: usage vs requests vs allocatable, CPU throttling, pending pods and node count, top namespaces, for 1 h to 30 d.                                                                                         |

![Capacity](docs/screenshots/capacity.jpg)

## How the numbers are calculated

- **Requests follow the scheduler**: init containers, sidecars (restartable init containers), pod
  overhead, pod-level resources, and in-place resize (`max(spec, allocated, actual)`).
- **Percentages are of allocatable**, not capacity, and are never clamped.
- **Free to schedule** is summed per node, only on nodes that are Ready, uncordoned and without a
  NoSchedule / NoExecute taint.
- **Requested but idle** is summed per pod (`max(0, request − usage)`), from PodMetrics. Node usage
  is not used for this because it includes the kubelet, the runtime and the OS.
- **The bar never shows idle requests as free.** Blue is used, purple is requested but idle (still
  reserved), grey is free to schedule, amber is usage above the request.
- **Provisioning classes use the current snapshot** and say so; they point at where to look.
  Numeric recommendations come only from history (Right-Sizing), and reductions need at least
  24 h of it. Memory is sized from the peak, never a percentile.
- **CPU throttling** is measured from CFS counters when Prometheus is connected; without it, it is
  labelled "likely".
- **Trends count requests only for pods bound to a node**, like the scheduler.
- The **Pending pre-check** never guesses: inter-pod affinity, topology spread, volumes, host ports
  and dynamic resource allocation are listed as "not evaluated".

![Pending pod pre-check](docs/screenshots/pending-precheck.jpg)

## Install

### Headlamp desktop

Open **Plugin Catalog** in Headlamp, search for "Node Resource Allocation", install it and reload
Headlamp.

### Headlamp in-cluster (Helm)

```yaml
pluginsManager:
  enabled: true
  configContent: |
    plugins:
      - name: headlamp-node-resource-allocation
        source: https://artifacthub.io/packages/headlamp/vasansapthagirivasan-headlamp-plugins/headlamp-node-resource-allocation
```

### Manual

Download `headlamp-node-resource-allocation-<version>.tar.gz` from the
[releases](https://github.com/vasansapthagirivasan/headlamp-plugins/releases) and extract it into
Headlamp's plugin directory (for example `~/.config/Headlamp/plugins/` on Linux desktop, or the
directory passed to `-plugins-dir` in-cluster).

## Permissions

The plugin only reads. Bind [deploy/rbac.yaml](deploy/rbac.yaml) to the users or groups who use
it:

| Resource                                                      | Verbs     | Without it                                                                 |
| ------------------------------------------------------------- | --------- | -------------------------------------------------------------------------- |
| `nodes`, `pods`                                               | get, list | The plugin cannot work.                                                    |
| `events`                                                      | get, list | Scheduler messages fall back to the Pod's `PodScheduled` condition.        |
| `metrics.k8s.io` `nodes`, `pods`                              | get, list | Requests and limits still shown; usage-based views are marked unavailable. |
| `apps`, `batch` controllers                                   | get, list | Workloads still rolled up from pods; no desired replicas or Job state.     |
| `horizontalpodautoscalers`, `poddisruptionbudgets`            | get, list | HPA / PDB tabs explain that they cannot read them.                         |
| `persistentvolumeclaims`                                      | get, list | The Pending check cannot tell whether a PVC is bound.                      |
| `services`, `services/proxy` (optional, monitoring namespace) | get       | No usage history: Trends and history-based Right-Sizing are off.           |

It never asks for `nodes/proxy`, secrets or `pods/exec`. A missing permission degrades only the
panel that needs it and never signs the user out.

## Metrics history (optional)

Trends and Right-Sizing read Prometheus or VictoriaMetrics through the Kubernetes service proxy,
with the signed-in user's permissions; no extra backend. The plugin looks for a service named like
`prometheus-operated`, `prometheus-server`, `vmsingle-*` or `vmselect-*`, or uses the one set in
settings (⚙ on any page). It needs cAdvisor metrics (`container_cpu_usage_seconds_total`,
`container_memory_working_set_bytes`, `container_cpu_cfs_*`); kube-state-metrics adds the
requests, allocatable, pending-pod and node-count trends. Every other page works without it.

## Scale

Lists are read from the API server's watch cache (`resourceVersion=0`), polled every 30 s (pods,
nodes, node metrics), every 1 min (controllers, HPAs, PDBs) and every 2 min (PodMetrics, Failed
pods); all intervals are configurable, and paused while the browser tab is
hidden. Pages share one cache, so switching pages does not refetch. All aggregation is linear in the
number of pods and is tested at 70 nodes × 60 pods.

## Troubleshooting

- **The plugin is not in the sidebar after installing**: open Settings → Plugins. If it is listed as
  incompatible from an earlier install, run `localStorage.removeItem('headlampPluginSettings')` in
  the browser console and reload.
- **"Metrics API unavailable"**: install
  [metrics-server](https://github.com/kubernetes-sigs/metrics-server) or grant `get, list` on
  `metrics.k8s.io`.
- **"Permission denied reading events"**: see [Permissions](#permissions).

## Develop

```sh
npm ci
npm start        # watch build, load into a running Headlamp
npm run check    # format, types, lint, tests
npm run package  # release tarball
```

The Kubernetes arithmetic lives in pure, unit-tested modules under `src/model/`. The design and the
calculation fixes are described in [docs/ENGINEERING_ASSESSMENT.md](docs/ENGINEERING_ASSESSMENT.md).

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
