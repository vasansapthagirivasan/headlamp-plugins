# Architecture

The plugin is read-only and has no backend. Every figure comes from the Kubernetes API (through
Headlamp's authenticated proxy, so the signed-in user's own RBAC applies), metrics-server, the
kubelet Summary API, and optionally Prometheus / VictoriaMetrics.

## Layers

```
src/hooks/   data: polled lists with a shared stale-while-revalidate cache
src/model/   pure TypeScript: every calculation, unit-tested, no React
src/components/, src/pages/   UI only: render model output, never compute figures
```

### Data (`src/hooks`)

| Hook                  | Reads                                                                                              | Cadence                  |
| --------------------- | -------------------------------------------------------------------------------------------------- | ------------------------ |
| `useClusterData`      | nodes, active Pods, node metrics, `FailedCreatePodSandBox` events, kubelet stats                   | lists 30 s, events 1 min |
| `useStorageStats`     | `/api/v1/nodes/<node>/proxy/stats/summary` for each Ready node                                     | 2 min (setting)          |
| `useNodeData`         | one node, its Pods (field selector), its metrics, its kubelet stats                                | lists 30 s               |
| `usePodMetrics`       | cluster-wide PodMetrics                                                                            | 2 min                    |
| `useWorkloadObjects`  | controllers, HPAs, PDBs                                                                            | 1 min                    |
| `useReplicaSetOwners` | ReplicaSets as `PartialObjectMetadataList`, only while some Pod's ReplicaSet is not a Deployment's | 1 min                    |

- Lists use `resourceVersion=0` (served from the API server watch cache).
- `usePolled` keeps one cache per cluster + path, shared by every page, and pauses while the tab
  is hidden.
- `useStorageStats` runs one **shared round** per node set: concurrent callers await the same
  in-flight promise, and a round younger than 90% of the interval is reused. At most 6 kubelet
  requests are in flight; the first 403 stops the round (RBAC on `nodes/proxy` is cluster-wide).
  It keeps the previous round to compute network rates.

### Model (`src/model`)

| Module                     | Purpose                                                                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quantity`                 | Kubernetes quantities (m, Ki, Mi, Gi, k, M, G, exponents, plain bytes) and formatting                                                                                             |
| `podResources`             | effective requests / limits with scheduler rules: init peak, sidecars, overhead, pod-level resources, resize                                                                      |
| `aggregate`                | per-node `NodeAllocation` and the `ClusterSummary`; every percentage divides by allocatable                                                                                       |
| `storage`                  | kubelet Summary API → node filesystem, separate image filesystem, inodes, PIDs, per-Pod ephemeral usage, network counters and rates                                               |
| `cidr`, `network`          | Pod IP headroom from `spec.podCIDRs`, host ports, network-agent readiness, IP-exhaustion events                                                                                   |
| `bottleneck`               | what fills first per node, stranded capacity, largest free block per resource                                                                                                     |
| `ephemeralRisk`            | per-Pod ephemeral usage vs limit, near-limit list, limits vs free disk                                                                                                            |
| `attention`                | node verdict text and the ranked "Needs attention" list                                                                                                                           |
| `capacity`                 | replica planner, fragmentation, node grouping with the auto-pick (`pickGroupDimension`)                                                                                           |
| `composition`              | requests on one node by owning workload                                                                                                                                           |
| `workloads`, `owners`      | Pod -> top owner: Deployment by `pod-template-hash`, Rollout by `rollouts-pod-template-hash`, else the ReplicaSet's controller from the metadata list; `managedBy` on controllers |
| `search`, `workloadFilter` | multi-term search (or within a field, and across fields, `-` excludes, generated labels skipped) and the filter's URL form                                                        |
| `standalone`               | Pods without a controller: age, creator from `managedFields`, emptyDir, risks                                                                                                     |
| `pending*`, `scheduling`   | scheduler message parsing, reason groups, per-node pre-check with shortfalls                                                                                                      |

## Decisions

- **Allocatable is the denominator** for request, limit and usage percentages of CPU, memory and
  ephemeral storage (as `kubectl top nodes` does). Node disk divides by filesystem capacity; Pod
  IPs by the usable addresses in `spec.podCIDRs`.
- **Ephemeral storage is not node disk.** Ephemeral usage is the sum of Pod
  `ephemeral-storage.usedBytes` (writable layers, logs, disk-backed emptyDirs) and lives on the
  node filesystem; the two are shown side by side and never added.
- **statfs figures are shown as reported**: used + available can be less than capacity
  (reserved blocks), so neither is derived from the other.
- **Unknown is not zero**: no metrics → "not measured"; a node with no Pods is a measured 0; no
  `podCIDR` → "IP pool not visible".
- **Inference is labelled**: the network agent is matched by DaemonSet name and the UI says so.
- **Hue identifies the resource, shape identifies the figure.** Status colours (green / amber /
  red) mean health only; network uses neutral grey so there is no fifth resource hue.
- **Layout from measured width** (`useElementWidth`, `twoColumns`, `cardColumns`), not viewport
  breakpoints: Headlamp's sidebar and zoom take space a media query cannot see.

## Failure handling

| Missing                       | Effect                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| metrics-server                | banner; CPU / memory usage "not measured"; requests and limits still shown           |
| `nodes/proxy` (kubelet stats) | banner naming the permission; ephemeral usage, disk, PIDs, throughput "not measured" |
| one kubelet not answering     | banner lists the node; that node's storage figures read N/A                          |
| events                        | scheduler messages fall back to the Pod condition; IP failures not shown             |
| controllers / HPA / PDB       | the affected tab explains it cannot read them                                        |
| node deleted while open       | the node page shows "not found"                                                      |
