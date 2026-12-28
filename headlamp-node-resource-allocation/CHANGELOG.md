# Changelog

## 0.5.1

- **Workloads: find any kind quickly.** Kind chips with counts above the table (several can be
  combined), multi-select Namespace and Kind filters, and 50 rows per page (100 / 250
  selectable) on the Nodes, Workloads and node Workloads / Pods tables. Headlamp's default of 15,
  sorted by CPU request, left StatefulSets and standalone Pods pages away on large clusters.
- **Multi-term search.** Each term is a chip: plain words match name, namespace, kind or label
  (any word may match), `ns:` `kind:` `label:` narrow to one field, `-word` excludes. Rows say why
  they matched. Generated labels (UIDs, template hashes) are no longer searched: `db` matched a
  Job through its random `controller-uid`.
- **Real owners.** Argo Rollouts are one row per Rollout (from `rollouts-pod-template-hash`), not
  one per ReplicaSet revision; other ReplicaSets resolve to their controller through a
  metadata-only ReplicaSet list, fetched only when labels cannot tell. Controllers that an operator
  manages show "managed by …". Standalone Pods are tagged.
- **Shareable views and export.** The Workloads filter lives in the URL; **Copy link** shares it
  (with a fallback for plain-http Headlamp). **Export CSV** downloads the rows shown.
- **Node page: kind chips** above the node's workloads.
- **Reliability: Standalone Pods tab.** Pods no controller owns, with age, creator (`kubectl run`,
  `kubectl debug`, …), requests held, emptyDir data and the risk; a summary tile on the page.
  Static (mirror) Pods are excluded.
- `package-lock.json`: the root package version is correct again, and six dependency entries that
  the 0.5.0 version bump changed by mistake are restored (no dependency changed).
- RBAC: optional `list` on `apps/replicasets` (metadata only) in `deploy/rbac.yaml`.

## 0.5.0

- **Four resources, one colour each, on every page**: CPU purple, memory blue, ephemeral storage
  green, node disk orange (network stays neutral grey). Inside a bar the shape says which figure
  it is: tinted requested, solid used, striped above request, white tick for summed limits (`›`
  beyond the bar).
- **Overview (redesigned)**: resource cards with capacity, allocatable, requested, used, limits
  and free; a ranked **Needs attention** list (NotReady, network agent not Ready, Pod IPs
  exhausted, pressure, nodes full on a resource with the capacity they strand, Pending Pods,
  memory overcommit, disks ≥ 85%, Pods near their ephemeral limit, cordoned) whose links filter
  the node table or open the page; **node groups** with an explained auto-pick (node pool, zone,
  capacity type, instance type, role, architecture / OS, node size, or any label) remembered per
  cluster; a **cluster capacity** table (capacity, allocatable, reserved, requested, used,
  limits). Status pills in the header.
- **Nodes table**: each node shows its capacity; CPU, memory and ephemeral cells show request %,
  used and requested / allocatable with the limit %; new Ephemeral storage, Node disk space,
  **Fills first** and **Pod IPs** columns; pressure conditions next to the status; the limits
  column moved to the column menu (each cell shows its limit). "Disk used ≥" filter and a
  removable "selected nodes" filter. CSV carries the new figures.
- **Node detail (redesigned)**: a verdict banner, five resource cards with capacity / allocatable
  / reserved, "what is using this node" by workload (CPU, memory or ephemeral), conditions with
  their age, top ephemeral-storage consumers and limits vs free disk, scheduling (Pod slots,
  taints, host ports, PIDs, reserved), top network talkers.
- **Pending Pods**: insufficient ephemeral storage is its own reason; a closest-node column with
  the exact shortfall; requests include ephemeral storage; side panels with reason counts, the
  largest free block per resource on one node, and what would help.
- **Reliability**: Pods near their ephemeral-storage limit, Pod IP allocation failures
  (FailedCreatePodSandBox), and network-plugin agent readiness per node.
- **Workloads**: the workload panel lists the nodes its Pods run on and what fills first there.
- **Data**: ephemeral-storage requests and limits follow the scheduler's rules (init containers,
  sidecars, overhead, resize). Usage, node filesystem, inodes, PIDs and network counters come
  from the kubelet Summary API through the API server (optional `get nodes/proxy`), at most 6
  nodes at a time, on its own interval (default 2 min), one shared round for all pages, stopping
  at the first 403. Pod IPs from `spec.podCIDRs`. Without a source, figures read "not measured";
  ephemeral storage and node disk are never added together.
- Memory limits above 100% of allocatable are now flagged (OOM risk with requests ≥ 90%); CPU
  limits stay at 150%.
- Settings: storage stats on/off and refresh interval.

## 0.4.0

- **One design system on every page**: a segmented allocation bar (blue used, purple requested
  but idle and still reserved, grey free to schedule, amber usage above request) with a legend
  wherever it appears, request-percentage chips, and a tab strip linking all seven pages.
- **Nodes**: summary cards for nodes, cluster CPU and memory, limit overcommit, pending pods by
  reason, nodes with warnings (one click filters the table), capacity and reliability; table
  columns for limits and pressure conditions; CSV export. High requests (≥ 85%) and memory
  limits above 150% of allocatable now count as node warnings.
- **Workloads**: provisioning classes with their rules (well, over, under, no requests, no usage
  data) and controller-based health (desired / ready replicas, failed Jobs, stuck rollouts, crash
  loops, restarts, OOM kills). CronJobs between runs, scaled-to-zero Deployments and failed Jobs
  are listed. Filters for namespace, kind, QoS, provisioning, health and "only problematic".
- **Workload panel** (no page change): Overview, Pods, Events, HPA and PDB tabs.
- **Pending Pods**: a plain-language "Why can't this Pod schedule?", PVC status, all scheduling
  constraints, and the full scheduler message. A pass on the evaluable checks is never shown as
  a fit.
- **Reliability**: restarts, unhealthy workloads, node readiness and HPA problems.
- **Right-Sizing** (needs Prometheus or VictoriaMetrics): CPU from P95 + 15%, memory from the peak
  - 20%, CFS throttling, confidence from observed history. Reductions need 24 h of history;
    increases are always shown. Without history only snapshot signals are shown.
- **Trends** (optional, same source): usage vs requests vs allocatable, throttling, pending pods
  and nodes, top namespaces, for 1 h to 30 d.
- Settings: refresh intervals and the metrics-history endpoint (auto-detected or set by hand).
- New optional permissions: apps, batch, autoscaling, policy, persistentvolumeclaims; services
  and services/proxy for metrics history only. Each degrades on its own when missing.

## 0.3.0

First public release.

- Pages: Nodes, Node detail, Workloads, Capacity, Reliability and Pending Pods.
- Scheduler-accurate requests: init containers, sidecars, pod overhead, pod-level resources,
  in-place resize, and every extended resource (GPUs, hugepages, ephemeral-storage).
- Free capacity counted per node, only on nodes a Pod can land on; requested-but-idle counted per
  pod; usage percentages use only the nodes that report metrics.
- Capacity: replica planner, fragmentation, breakdown by node pool, zone, instance type and role.
- Reliability: OOMKilled containers, memory-pressure eviction exposure, containers at their memory
  or CPU limit, evicted and preempted pods.
- Pending Pods: grouped by scheduler reason with suggested fixes; per-node pre-check of cordon,
  taints, node selector / affinity and resources; scheduling-gated and preempting pods recognised.
- Lists read from the API server watch cache and shared between pages.
