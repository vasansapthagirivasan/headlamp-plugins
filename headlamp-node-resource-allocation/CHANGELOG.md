# Changelog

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
