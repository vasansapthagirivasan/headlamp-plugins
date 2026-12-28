# Node Resource Allocation for Headlamp

See what your nodes have **promised** (requests), what they **cap** (limits) and what is **really
used** — for CPU, memory, ephemeral storage and node disk space, per cluster, per node, per
workload — and why Pending pods are not scheduling. Read-only,
no backend, no agents: everything comes from the Kubernetes API and metrics-server with the
signed-in user's own permissions.

![Dashboard](docs/screenshots/dashboard.jpg)

## What it shows

| Page             | Answers                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**     | Capacity, allocatable, requested, used and limits for CPU, memory, ephemeral storage and node disk; a ranked **Needs attention** list; node groups (auto-detected pool, zone, capacity type, instance type, role, architecture, node size, or any label); a cluster capacity table; and the node table with what **fills first** on each node and its Pod IP headroom. |
| **Node detail**  | A one-line verdict ("Full on Memory: 1.2 GiB left") with the capacity it strands; CPU, memory, ephemeral, node disk and Pod IP cards with capacity / allocatable / reserved; what is using the node by workload; conditions, top ephemeral-storage consumers, limits vs free disk, host ports, PIDs, network throughput; workloads and Pods.                           |
| **Workloads**    | Requests vs. usage, provisioning class and health per workload under its real owner (Deployment, StatefulSet, DaemonSet, Job, CronJob, Argo Rollout, operator resources, standalone Pod). Multi-term search, kind chips, shareable filter links and CSV export. A side panel shows pods, events, HPA and PDB.                                                          |
| **Capacity**     | How many more replicas of a workload (or a custom size) fit, on which nodes, and which resource runs out first; fragmentation; breakdown by node pool, zone, instance type and role.                                                                                                                                                                                   |
| **Reliability**  | OOMKilled and restarting containers, eviction exposure (ranked like the kubelet does), containers at a limit, Pods near their ephemeral-storage limit, Pod IP allocation failures, network-agent readiness, evictions, unhealthy workloads, node readiness, HPA problems and standalone Pods (no controller recreates them).                                           |
| **Pending Pods** | Pending pods grouped by the scheduler's reason (including insufficient ephemeral storage), the closest node and exactly what it lacks, the largest free block of each resource on a single node, what would help, and a per-node pre-check of the filters that can be evaluated exactly.                                                                               |
| **Right-Sizing** | With Prometheus or VictoriaMetrics: per-container request recommendations from 1–30 days of history (P95 CPU, peak memory, CFS throttling) with a confidence level. Without it: what the current snapshot can say, and no numbers to apply.                                                                                                                            |
| **Trends**       | With Prometheus or VictoriaMetrics: usage vs requests vs allocatable, CPU throttling, pending pods and node count, top namespaces, for 1 h to 30 d.                                                                                                                                                                                                                    |

![Node detail](docs/screenshots/node-detail.jpg)

### Finding workloads

Each search term is a chip (type it, then press Enter):

| Term              | Matches                                        |
| ----------------- | ---------------------------------------------- |
| `db`              | name, namespace, kind or a label contains "db" |
| `ns:shop, team-a` | namespace contains shop **or** team-a          |
| `kind:state`      | kind starts with "state" (StatefulSet)         |
| `label:tier=db`   | a label `key=value` contains the value         |
| `-test`           | excludes anything `test` would match           |

Plain words are alternatives (`db` `web` = db **or** web); different fields must all match
(`db` `ns:shop` = db **in** shop). Generated labels (UIDs, template hashes, Pod indexes) are not
searched, so `db` does not match a random `controller-uid`. Each row says why it matched.

The **Namespace** and **Kind** filters take several values, and the **kind chips** above the table
(`Deployment 168 · StatefulSet 21 · Pod 6 …`) combine the same way. The filter is kept in the URL:
**Copy link** shares the exact view, and **Export CSV** downloads the rows shown. Long lists show
50 rows per page (100 or 250 selectable).

Workloads appear under their top owner: Argo Rollouts are recognised from their
`rollouts-pod-template-hash` label (all revisions in one row), and other ReplicaSets are resolved
through their ownerReferences from a metadata-only ReplicaSet list, fetched only when needed.
Controllers that an operator manages say so ("managed by Kafka kafka").

![Workloads search](docs/screenshots/workloads.jpg)

![Capacity](docs/screenshots/capacity.jpg)

## Four resources, one colour each

| Resource              | Colour | Requests and limits from | Usage from                                           | Percentages of                |
| --------------------- | ------ | ------------------------ | ---------------------------------------------------- | ----------------------------- |
| **CPU**               | Purple | Pod specs                | metrics-server                                       | allocatable CPU               |
| **Memory**            | Blue   | Pod specs                | metrics-server                                       | allocatable memory            |
| **Ephemeral storage** | Green  | Pod specs                | kubelet stats: sum of Pod `ephemeral-storage` used   | allocatable ephemeral-storage |
| **Node disk space**   | Orange | — (none exist)           | kubelet stats: `node.fs` (and `imageFs` if separate) | filesystem capacity           |

Inside a bar the colour is the resource and the shape is the figure: tinted = requested (reserved
whether used or not), solid = actual usage, striped = usage above the request, white tick = summed
limits (`›` when the limits are beyond the bar), empty track = free to schedule. Node disk shows
used of capacity only: a filesystem has no requests or limits.

**Ephemeral storage and node disk are never added together.** Pod ephemeral storage (writable
layers, container logs, disk-backed `emptyDir`) is stored _on_ the node's filesystem, so it is a
part of "disk used", not something on top of it. Disk used, available and capacity are shown as
the kubelet's statfs reports them; `used + available` is often less than capacity (reserved
blocks), so none of them is derived from the others.

## Works on any distribution

Nothing assumes a provider. Node groups pick the first **useful** dimension (at least 2 values,
carried by at least 80% of nodes) in this order, and say why:

| Dimension         | Read from                                                                                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node pool         | `karpenter.sh/nodepool`, `cloud.google.com/gke-nodepool`, `eks.amazonaws.com/nodegroup`, `alpha.eksctl.io/nodegroup-name`, `kubernetes.azure.com/agentpool`, `agentpool`, `node.kubernetes.io/pool` |
| Zone              | `topology.kubernetes.io/zone` (legacy `failure-domain.beta.kubernetes.io/zone`)                                                                                                                     |
| Capacity type     | `karpenter.sh/capacity-type`, `eks.amazonaws.com/capacityType`, `cloud.google.com/gke-spot` / `gke-preemptible`, `kubernetes.azure.com/scalesetpriority`                                            |
| Instance type     | `node.kubernetes.io/instance-type`                                                                                                                                                                  |
| Role              | `node-role.kubernetes.io/*`                                                                                                                                                                         |
| Architecture / OS | `kubernetes.io/arch`, `kubernetes.io/os`                                                                                                                                                            |
| Node size         | derived from node capacity, so it works on bare metal and clusters without labels                                                                                                                   |

A zone label with one value everywhere (for example AKS without availability zones) is skipped.
Any node label with 2–50 values can be chosen instead; nodes without it are shown as their own
"(not labelled)" group, never hidden. The choice is remembered per cluster.

Pod IP headroom uses `spec.podCIDRs`. When the network plugin assigns IPs without a node range
(for example the AWS VPC CNI or Cilium cluster-pool mode), the pool reads "not visible" rather
than a guessed number. The network agent is matched by DaemonSet name (Cilium, Calico, Flannel,
Canal, AWS VPC CNI, Azure CNS, Weave, Antrea, Kube-OVN, OVN-Kubernetes, OpenShift SDN,
kube-router) and labelled as inferred; distributions that build the plugin in (k3s) show
"not found".

## How the numbers are calculated

- **Requests follow the scheduler**: init containers, sidecars (restartable init containers), pod
  overhead, pod-level resources, and in-place resize (`max(spec, allocated, actual)`).
- **Percentages are of allocatable**, not capacity, and are never clamped.
- **Free to schedule** is summed per node, only on nodes that are Ready, uncordoned and without a
  NoSchedule / NoExecute taint.
- **Requested but idle** is summed per pod (`max(0, request − usage)`), from PodMetrics. Node usage
  is not used for this because it includes the kubelet, the runtime and the OS.
- **The bar never shows idle requests as free.** Requested-but-idle is drawn tinted in the
  resource's colour and is still reserved; only the empty track is free to schedule.
- **Usage percentages divide by allocatable** too (the same as `kubectl top nodes`), so request,
  limit and usage percentages of one resource share one denominator. Node disk utilisation divides
  by filesystem capacity.
- **Fills first** is the resource with the highest request share on a node (CPU, memory,
  ephemeral storage, Pod slots or Pod IPs). At 90% or more the node counts as full on it, and the
  free requests of the other resources on that node are reported as **stranded**: a Pod that also
  needs the full resource cannot use them.
- **Memory overcommit** is flagged as soon as memory limits exceed 100% of allocatable (memory
  cannot be throttled), and as an OOM risk when requests are also at 90% or more. CPU limits are
  flagged above 150%, since CPU overcommit only throttles.
- **Free blocks** on the Pending page are the largest request of each resource that fits on one
  open node: free capacity summed over nodes cannot hold a single Pod.
- **Network throughput** is the average between two kubelet rounds; a counter reset (container
  restart) skips the interval instead of showing a negative or a spike. No "% of network" is
  shown: Kubernetes does not know the link speed.
- **Missing data is N/A, never 0**: without metrics-server, CPU and memory usage read N/A; without
  kubelet stats, ephemeral usage and node disk read N/A while ephemeral requests and limits are
  still shown. A node with no Pods reports a measured 0.
- **Provisioning classes use the current snapshot** and say so; they point at where to look.
  Numeric recommendations come only from history (Right-Sizing), and reductions need at least
  24 h of it. Memory is sized from the peak, never a percentile.
- **CPU throttling** is measured from CFS counters when Prometheus is connected; without it, it is
  labelled "likely".
- **Trends count requests only for pods bound to a node**, like the scheduler.
- The **Pending pre-check** never guesses: inter-pod affinity, topology spread, volumes, host ports
  and dynamic resource allocation are listed as "not evaluated".

![Pending Pods](docs/screenshots/pending.jpg)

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

| Resource                                                      | Verbs     | Without it                                                                                                    |
| ------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------- |
| `nodes`, `pods`                                               | get, list | The plugin cannot work.                                                                                       |
| `events`                                                      | get, list | Scheduler messages fall back to the Pod's `PodScheduled` condition; Pod IP allocation failures are not shown. |
| `metrics.k8s.io` `nodes`, `pods`                              | get, list | Requests and limits still shown; usage-based views are marked unavailable.                                    |
| `apps`, `batch` controllers                                   | get, list | Workloads still rolled up from pods; no desired replicas or Job state.                                        |
| `apps` `replicasets` (metadata only)                          | list      | Pods of non-Deployment ReplicaSets (operators) show their ReplicaSet instead of its owner.                    |
| `horizontalpodautoscalers`, `poddisruptionbudgets`            | get, list | HPA / PDB tabs explain that they cannot read them.                                                            |
| `persistentvolumeclaims`                                      | get, list | The Pending check cannot tell whether a PVC is bound.                                                         |
| `services`, `services/proxy` (optional, monitoring namespace) | get       | No usage history: Trends and history-based Right-Sizing are off.                                              |
| `nodes/proxy` (optional, see below)                           | get       | Ephemeral usage, node disk, PIDs and network throughput read N/A; a banner says why.                          |

It never asks for secrets or `pods/exec`. A missing permission degrades only the panel that needs
it and never signs the user out.

**About `nodes/proxy`.** Ephemeral-storage usage and node filesystem figures exist only in the
kubelet Summary API (`/api/v1/nodes/<node>/proxy/stats/summary`); metrics-server does not carry
them. The plugin only sends GET requests to that one path, but the permission itself reaches the
whole kubelet API, which is close to exec on every node. It is therefore a separate, optional role
in [deploy/rbac.yaml](deploy/rbac.yaml): grant it only to people you would trust with node access,
or turn the source off in settings (⚙ → Storage stats → Off).

## Metrics history (optional)

Trends and Right-Sizing read Prometheus or VictoriaMetrics through the Kubernetes service proxy,
with the signed-in user's permissions; no extra backend. The plugin looks for a service named like
`prometheus-operated`, `prometheus-server`, `vmsingle-*` or `vmselect-*`, or uses the one set in
settings (⚙ on any page). It needs cAdvisor metrics (`container_cpu_usage_seconds_total`,
`container_memory_working_set_bytes`, `container_cpu_cfs_*`); kube-state-metrics adds the
requests, allocatable, pending-pod and node-count trends. Every other page works without it.

## Storage stats (optional)

With `nodes/proxy`, the plugin reads each Ready node's kubelet Summary API every 2 minutes
(configurable: 1, 2, 5 or 10 min), at most 6 nodes at a time, and stops the round at the first 403. That is one request per node per interval (about 15–200 KB each), so 300 nodes every 2 min
is roughly 2.5 requests per second through the API server. NotReady nodes are skipped. Polling
pauses while the tab is hidden.

## Scale

Lists are read from the API server's watch cache (`resourceVersion=0`), polled every 30 s (pods,
nodes, node metrics), every 1 min (controllers, HPAs, PDBs) and every 2 min (PodMetrics, Failed
pods); all intervals are configurable, and paused while the browser tab is
hidden. Pages share one cache, so switching pages does not refetch. All aggregation is linear in the
number of pods and is tested at 70 nodes × 60 pods, and at 500 nodes × 15,000 pods with storage.

## Troubleshooting

- **Only Deployments appear in Workloads**: other kinds may be on later pages (the table is sorted
  by CPU request). Use the kind chips or the Kind filter; the chip counts show every kind found.
- **The plugin is not in the sidebar after installing**: open Settings → Plugins. If it is listed as
  incompatible from an earlier install, run `localStorage.removeItem('headlampPluginSettings')` in
  the browser console and reload.
- **"Metrics API unavailable"**: install
  [metrics-server](https://github.com/kubernetes-sigs/metrics-server) or grant `get, list` on
  `metrics.k8s.io`.
- **"Permission denied reading events"**: see [Permissions](#permissions).
- **"No permission to read kubelet stats"**: ephemeral usage and node disk need `get` on
  `nodes/proxy` (optional role in [deploy/rbac.yaml](deploy/rbac.yaml)); everything else works.
- **Node disk shows N/A for one node only**: that kubelet did not answer through the API server
  proxy (the banner lists it). Check the node is Ready and the API server can reach port 10250.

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
