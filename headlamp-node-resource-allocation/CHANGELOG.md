# Changelog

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
