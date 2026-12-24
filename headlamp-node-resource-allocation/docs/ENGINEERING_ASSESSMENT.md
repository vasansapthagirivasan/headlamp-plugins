# Engineering assessment — Node Resource Allocation plugin (v0.2.0 → v0.3.0)

Date: 2026-12-24. Scope: every file under `src/`, the data flow from the API server to each page,
and behaviour against Kubernetes 1.36 (the lab runs k3s v1.36.5).

## 1. Existing architecture

```
ApiProxy.request (user's own token, so their RBAC applies)
   │  usePolled: interval poller, pauses while the tab is hidden
   ├─ /api/v1/nodes                                   30 s
   ├─ /api/v1/pods?fieldSelector=phase!=Succeeded,…   30 s
   ├─ /apis/metrics.k8s.io/v1beta1/nodes              30 s
   ├─ /apis/metrics.k8s.io/v1beta1/pods              120 s  (Workloads, node page)
   └─ /api/v1/events?fieldSelector=reason=FailedScheduling  30 s (Pending page)
        │
        ▼
 adapters.ts  (raw JSON → NodeLike / PodRow / Usage)       pure, unit-tested
 podResources.ts  (effective pod requests: init peak, sidecars, overhead, pod-level resources)
 aggregate.ts / workloads.ts / pending.ts / pendingInsight.ts
        │
        ▼
 Pages: Dashboard · Node detail · Workloads · Pending Pods
```

Strengths worth keeping:

- All Kubernetes arithmetic is in pure `src/model/*` modules with about 120 tests.
- It is read-only and adds no backend.
- It parses quantities exactly, keeping "not set" separate from zero.
- Percentages are taken against allocatable, not capacity.

## 2. Bugs and calculation inaccuracies found

| # | Severity | Problem | Effect |
|---|----------|---------|--------|
| C1 | Critical | `usePolled` clears its data on every manual **Refresh**, because the nonce is part of the reset effect. | The whole page flashes to a loader and every table loses its sort, filter and scroll state. Navigating between pages always starts from empty. |
| C2 | Critical | **Free to schedule** = cluster allocatable − cluster requests. | It counts NotReady and cordoned nodes, and one over-committed node hides free space on the others. The figure overstates what the scheduler can actually place. |
| C3 | Critical | **Requested but idle** = requests − *node* usage. | Node usage includes the kubelet, the container runtime and the OS, so idle capacity is understated. It is also a net figure, so a pod using 3× its request hides another pod's waste. The correct value is Σ per pod of max(0, request − usage), which needs PodMetrics. |
| C4 | Critical | Usage % and idle use the whole cluster as denominator even when only some nodes report metrics. | Usage reads too low during a partial metrics-server outage. |
| C5 | Critical | "Pending that fit" checks only CPU and memory headroom. | Cordoned, NotReady (tainted), full (max-pods) and selector-mismatched nodes are reported as fits, which points the operator at the wrong cause. |
| C6 | High | In-place Pod resize (GA in 1.35) is ignored: requests are read from `spec` only. | The scheduler and kubelet account for `max(spec, status.allocatedResources, status.resources)` while a resize is pending. During a resize the plugin disagrees with the scheduler. |
| C7 | High | Scheduling-gated Pods (`spec.schedulingGates`, used by Kueue and similar) appear as scheduling failures with reason "Unknown". | False alarms. A gated Pod is waiting on purpose; the scheduler has not tried it. |
| C8 | High | Pods with `status.nominatedNodeName` (preemption under way) are not distinguished. | The page misses "the scheduler is evicting victims for this Pod". |
| C9 | Medium | The CronJob owner heuristic (`-\d{8,10}$`) misattributes Jobs named like `backup-20241201`. | Wrong workload roll-up. |
| C10 | Medium | Workload efficiency = usage of pods **with** metrics ÷ requests of **all** pods. | New pods without samples make workloads look over-provisioned. |
| C11 | Medium | The QoS fallback compares request and limit as strings (`"1"` vs `"1000m"`). | A Guaranteed Pod is misread as Burstable when `status.qosClass` is missing. |
| C12 | Medium | Extended resources (GPUs, hugepages, ephemeral-storage) are ignored entirely. | GPU nodes look empty and a GPU-starved Pending Pod looks like it "fits". |
| C13 | Scale | Every 30 s cluster-wide pod list is a quorum read from etcd. | On 70–100 nodes (3–6k pods, 20–60 MB) this is avoidable control-plane load. `resourceVersion=0` serves it from the API server's watch cache instead. |

## 3. Missing capabilities, from the questions operators actually ask

| Operator question during an incident or planning session | Current answer |
|---|---|
| "Can I scale this Deployment to 20 replicas? How many more fit?" | None. |
| "We have 40 free cores, so why does a 4-core Pod stay Pending?" (fragmentation) | None. |
| "Which node pool or zone is full?" | None. |
| "Which containers were OOMKilled, and what is their limit?" | None. |
| "Who gets evicted first if this node runs out of memory?" | None. |
| "Which Pods were evicted or preempted, and why?" | None (Failed pods are not listed). |
| "Which containers sit at their CPU limit, so throttling is likely?" | None. |
| "Which GPU or extended resources are left?" | None. |

## 4. Plan, by class

### Critical fixes (in v0.3.0)

C1–C13 above.

### High-value improvements (in v0.3.0)

1. **Scheduling pre-check (simulator) for Pending Pods.** It evaluates, per node, the scheduler
   filters that can be computed exactly from data we already have:
   - NodeUnschedulable
   - TaintToleration (NoSchedule and NoExecute)
   - NodeSelector and required NodeAffinity (`matchExpressions` and `matchFields`)
   - NodeResourcesFit for CPU, memory, pods and every extended resource

   Anything it cannot evaluate is listed as "not evaluated", never guessed: inter-pod affinity,
   topology spread, volumes, host ports and DRA.
2. **Capacity page:**
   - **Replica planner:** pick a workload or type a Pod shape, and it computes how many more
     replicas fit on each node and in the cluster, and which resource limits it.
   - **Fragmentation:** the largest free block per resource, and capacity stranded for that shape.
   - **Node pool and zone breakdown,** with pools detected from Karpenter, GKE, EKS, AKS and
     eksctl labels.
3. **Reliability page:**
   - OOMKilled containers, with their limit and restart count.
   - **Eviction exposure:** Pods whose memory use is above their request, ranked the way the
     kubelet ranks eviction victims.
   - Containers near their memory limit.
   - Containers near their CPU limit, labelled "throttling likely", because the Metrics API cannot
     measure throttling.
   - Recent evictions and disruptions from `DisruptionTarget` conditions and Evicted Pods.
4. **Extended resources** on the node page: GPUs, hugepages and ephemeral-storage, requested vs.
   allocatable.
5. **Stale-while-revalidate cache** shared across pages: switching pages renders instantly from the
   last data and refreshes in the background.

### Additional enhancements (later)

- Plugin settings for refresh intervals. Threshold editing waits until `levelFor()` exists.
- CSV export of the node, workload and risk tables.
- A per-namespace "requests vs. ResourceQuota" view, which needs list on resourcequotas.

### Future possibilities (need data the Metrics API does not provide)

- **Right-sizing recommendations and forecasting.** These need usage *history* (p95 over days).
  The Metrics API is a single point-in-time sample, so recommending a new request from it would
  be fabricated precision. The honest path is an optional Prometheus data source, queried
  through Headlamp's service proxy, using `container_cpu_usage_seconds_total` and
  `container_memory_working_set_bytes`. Until then the plugin shows the efficiency band labelled
  as a snapshot, and makes no numeric recommendation.
- **Measured CPU throttling.** `container_cpu_cfs_throttled_periods_total` lives in cAdvisor,
  reachable only through `nodes/proxy`. That permission also allows exec-like access to the
  kubelet, so the plugin will not ask for it. Prometheus is the safe source.
- **Watch-based updates** instead of polling, for clusters well above 100 nodes.

## 5. Performance and scalability

- **Requests per minute** on the dashboard: 6 lists, plus 0.5 for PodMetrics. With
  `resourceVersion=0` none of them reaches etcd.
- **Polling:** it pauses in hidden tabs, and requests already in flight are not duplicated.
- **Shared cache:** one cache entry per cluster and path, so pages that need the same list share it.
- **Computation:** all aggregation is linear in the number of pods. The scale test covers 70 nodes
  × 60 pods (4,200 pods) in about 0.3 s, and the pre-check is O(pending × nodes), bounded by the
  Pending page.
- **Payload:** Pod JSON is the dominant cost. The Kubernetes API has no field projection for
  `spec`. Table output and metadata-only responses drop the fields we need, so the list stays as
  it is and is fetched from the watch cache.

## 6. Security and RBAC

- **Requests use the signed-in user's credentials.** Nothing is cached server-side, and the plugin
  has no backend.
- **It only reads:** it creates, patches and deletes nothing.
- **Minimum ClusterRole:**
  - `get, list` on nodes, pods and events.
  - `get, list` on `metrics.k8s.io` nodes and pods. These are optional; without them the
    plugin degrades.
- **Deliberately not requested:** `nodes/proxy`, secrets and `pods/exec`.
- **Pod specs** held in browser memory can contain inline env values. The plugin never renders
  env, and keeps the data only for the life of the page.
- **Each panel handles a 403 on its own,** with `autoLogoutOnAuthError=false`, so missing RBAC on
  events or metrics degrades that panel only and never signs the user out.

---

## v0.4: assessment and decisions

### Starting point (v0.3.0)

Six pages on one shared poll cache, scheduler-accurate request arithmetic, a pre-check of the
evaluable scheduler filters, and no backend. Gaps against the v0.4 brief:

| Area | Gap | Decision |
| --- | --- | --- |
| Visual language | Two bar styles (thin usage stripe on a request fill, plus per-panel scaled bars); requests coloured by a threshold band that is still a stub | One segmented bar everywhere (`model/segments.ts`, `AllocationBar`): used / requested-idle / free / above-request, with a legend wherever it is drawn. Bands colour only the request chip, so the bar stays correct while `levelFor()` is unimplemented |
| Workloads | No desired replicas, health, HPA or PDB; workloads without running pods invisible | Optional lists of apps/batch controllers, HPAs and PDBs (`useWorkloadObjects`), joined in `buildInsights`; pod-less objects listed |
| Provisioning | "Idle / Low / Over" bands without written rules | Five classes with written rules (`PROVISIONING_RULE`), labelled as snapshot-based |
| Pending | Pre-check table only | `explain()` builds one answer from the scheduler message, the pre-check and the PVCs; storage first; a pass is never shown as a fit |
| History | None (Metrics API is a snapshot) | Optional Prometheus / VictoriaMetrics through the service proxy (`model/prom.ts`); Right-Sizing and Trends only |
| Settings | Fixed intervals | Refresh intervals and metrics endpoint in localStorage (`settings.ts`), read live by `usePolled` |

### Calculation findings in this round

- **Trend requests double-counted Pending pods.** A first query summed
  `kube_pod_container_resource_requests` for Pending|Running pods, which includes unscheduled
  pods; in the lab that showed 80 cores requested on a 2-core node. Requests now count only pods
  that are bound (`kube_pod_status_scheduled`) and not finished, the same rule as the API path.
  Verified: 1.47 cores / 1.64 GiB in both the Prometheus and API calculations.
- **Coarse subqueries hide young workloads.** `[7d:30m]` evaluates on 30-minute boundaries, so a
  workload (or a Prometheus) younger than 30 minutes returned nothing. Right-sizing subqueries
  now step at 5 m (15 m for 30 d), separately from the chart resolution.
- **Rounding floors must not create increases.** A 16 MiB request using 1 MiB was "increase to
  32 MiB" because of the 32 MiB floor. `decide()` now compares the unrounded need.
- **Node warnings** include high requests (≥ the orange threshold start) and memory limits above
  150% of allocatable, so "nodes with warnings" is useful on a busy cluster.

### Right-sizing method

CPU request = P95 of the 5 m CPU rate × 1.15; memory request = peak working set × 1.2 (memory is
not compressible, so no percentile). Coverage = subquery steps with data × step. Confidence:
high = ≥ 90% of a ≥ 7 d window, medium = ≥ 24 h, low otherwise. Reductions require medium or
high; increases (usage above request, OOM kill, throttling ≥ 25% of CFS periods) are shown at
any confidence. Pods of earlier rollouts are folded into their workload by name prefix. Nothing
is applied.

### Known limits

- Headlamp's table hides trailing columns on narrow screens; columns are ordered by importance
  (health and provisioning before limits and QoS) and can be re-enabled from the column menu.
- Auto-detecting Prometheus lists services cluster-wide; with only a namespaced Role the user
  sets the service in settings.
- Inter-pod affinity, topology spread, volume topology, host ports and DRA are still reported as
  "not evaluated" by the pre-check.
