# Platform Engineering Toolkit for Headlamp

A read-only Headlamp plugin for platform engineers. It shows how Kubernetes objects relate to each
other and where they break: Pod internals, Service routing, network policy, dependencies and blast
radius, desired versus actual state, releases and what changed between them, storage, TLS
certificates and replica placement.

It has no backend. Every request goes through Headlamp with your own credentials, so your RBAC
decides what you see. The plugin never creates, changes or deletes anything.

![Overview](docs/screenshots/overview.jpg)

## Modules

| Module                   | What it answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**             | What is broken right now across all modules? Live status per module and a ranked list of findings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Pod Inspector**        | What is inside this Pod and what talks to it? An architecture diagram with drawn connectors (Service port → container port, container → volume, container → inferred target, NetworkPolicy egress) and hover tracing. Init containers in order, native sidecars, app and ephemeral containers (a searchable, collapsible explorer for Pods with 20+ containers), image registry / tag / digest / imageID, the full LoadBalancer → NodePort → Service port → targetPort → container port chain with endpoint state, container ↔ volume map, Pod Security Standards, ServiceAccount token, restart history with exit-code meaning, DNS and NetworkPolicy evaluation, and diagnostics split into confirmed failures, risks, observations and unknowns. |
| **Service Topology**     | Where does traffic for this Service go? Route → Service → EndpointSlice → Pod → Node, `targetPort` resolved per Pod (named ports included), and endpoint readiness.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Network Explorer**     | Ingress and Gateway API routes with backend health and controller status, NetworkPolicy isolation per namespace in plain language, a static **connectivity check** (can Pod A reach Pod B on port N?), a host-port / NodePort heatmap with conflicts, and DNS behaviour.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Dependency Map**       | What does this object depend on, and what breaks if it goes away? A graph from any object, transitive **impact analysis**, references to objects that do not exist, and ConfigMaps / Secrets / PVCs that nothing references.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Releases**             | What is deployed, what changed, and when? Argo CD Applications, Flux HelmReleases and Kustomizations, Helm releases and native rollouts in one dashboard and timeline, with Git commit links, chart and image versions, and a comparison of any two revisions down to Pod-template fields and rendered-manifest objects.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Intent & Drift**       | Did the cluster do what was asked? Desired vs ready replicas, stalled rollouts, Pods left on an old revision, controller lag, HPA-owned replicas and drift from the last `kubectl apply`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Storage & PVCs**       | Why is this claim Pending? Pod → PVC → PV → StorageClass → CSI driver, provisioning failures from events, Released volumes, Multi-Attach of RWO claims, blocked resizes, mount map and optional real usage from the kubelet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Certificates**         | What expires, and where is it served? TLS Secrets parsed in the browser (subject, SANs, issuer, chain, key), cert-manager Certificates and Issuers, hosts the certificate does not cover, and renewal-aware expiry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Topology & Placement** | Will a node or zone failure take this workload down? Zones → racks → nodes, where each replica runs, eligibility from node selectors, affinity, taints and cordons, and spread skew against the workload's own constraints.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### How information is labelled

The plugin keeps three kinds of evidence apart and says which one it shows:

- **Configured**: what the objects declare (selectors, routes, policies, ports).
- **Observed**: what controllers report in status (EndpointSlice readiness, Gateway
  `Accepted` / `Programmed`, Pod and container states).
- **Inferred**: hints, for example a Service name found in a container environment variable.
  They are drawn dashed and never presented as traffic.

The plugin reads no flow telemetry, so it never claims that traffic actually flowed. The
connectivity check evaluates NetworkPolicy objects. Whether your CNI enforces NetworkPolicy is not
visible in the API.

## Screenshots

![Releases dashboard and timeline](docs/screenshots/releases.jpg)

![What changed between two releases](docs/screenshots/release-compare.jpg)

![Pod Inspector: architecture diagram with connectors](docs/screenshots/pod-architecture.jpg)

![Pod Inspector: Service to container port chain](docs/screenshots/pod-ports.jpg)

![Pod Inspector: 23 containers](docs/screenshots/pod-many-containers.jpg)

![Dependency map and impact analysis](docs/screenshots/dependencies.jpg)

![Intent and drift](docs/screenshots/intent.jpg)

![Topology and placement](docs/screenshots/topology.jpg)

Screenshots were taken on the lab cluster used for validation (see docs/TESTING.md).

## Install

Requires Headlamp 0.30 or later.

### Headlamp desktop

Open **Plugin Catalog**, search for **Platform Engineering Toolkit**, install it and reload Headlamp.

### Headlamp in-cluster (Helm)

Use the plugin manager of the Headlamp chart:

```yaml
pluginsManager:
  enabled: true
  configContent: |
    plugins:
      - name: headlamp-platform-engineering-toolkit
        source: https://artifacthub.io/packages/headlamp/vasansapthagirivasan-headlamp-plugins/headlamp-platform-engineering-toolkit
```

### Manual install

Download `headlamp-platform-engineering-toolkit-<version>.tar.gz` from the
[releases](https://github.com/vasansapthagirivasan/headlamp-plugins/releases?q=pet-v) and check it
against `checksum.txt`. Extract it into Headlamp's plugin directory (for example
`~/.config/Headlamp/plugins/` on Linux desktop, or `/headlamp/plugins` in the container), then
reload Headlamp. The archive contains `headlamp-platform-engineering-toolkit/main.js` and
`package.json`.

### Upgrade

The catalog and the plugin manager install the newest version. For a manual install, replace the
plugin folder with the new archive and reload Headlamp. Settings are stored per browser and carry
over between versions.

## Permissions (RBAC)

[deploy/rbac.yaml](deploy/rbac.yaml) contains three ClusterRoles:

| Role                                     | Needed for                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headlamp-platform-toolkit-viewer`       | Required. `get` and `list` on Pods, Services, EndpointSlices, workloads and ControllerRevisions, policies, storage, Gateway API, cert-manager, Argo CD Applications and Flux objects. |
| `headlamp-platform-toolkit-secrets`      | Optional. Secret names for broken-reference checks, TLS certificates for expiry, and Helm release records for the Releases page.                                                      |
| `headlamp-platform-toolkit-volume-usage` | Optional. `nodes/proxy` for kubelet volume usage on the Storage page.                                                                                                                 |

Without a permission the affected module says what it could not read and shows the rest. A
reference whose kind cannot be listed is marked **not verified**. It is never reported as broken.

**Secrets.** Generic Secrets are requested as metadata only (names and labels), so their values
are never transferred. TLS Secrets are read in full because the certificate is needed. The private
key is dropped as soon as the response arrives and is never stored, shown or logged. Kubernetes
RBAC cannot limit `list secrets` to metadata, so grant the optional role only to people who may
already read Secrets. You can also turn TLS Secret reading off in the plugin settings.

**Helm records.** Helm stores each release revision in a Secret. Its labels (revision, status,
time) come with the metadata list. Only the record of the release you open is read in full, and
it is reduced in the browser before anything is kept:

- kept: chart name, chart version, app version, and the rendered manifest;
- dropped: the values you passed to Helm;
- reduced: Secret objects inside the manifest keep their key names and a fingerprint of each
  value.

You can turn decoding off in settings.

## Settings

Open the gear icon on any page to set:

- how often lists refresh;
- whether TLS Secrets may be read;
- whether Helm release records may be decoded (Releases page);
- the cluster DNS domain;
- the zone label and rack labels used for topology.

Settings are stored in the browser.

## Scale and performance

- One shared, deduplicated list per resource for all modules. Lists use `resourceVersion=0`, so
  the API server answers from its watch cache. Data revalidates in the background while the
  cached copy is shown.
- Polling pauses while the browser tab is hidden. Slow-changing lists (StorageClasses, CSI,
  certificates) refresh less often.
- The models are pure functions and are tested at 100 nodes, 10,000 Pods and 2,000 Services. The
  full relationship graph builds in about 0.3 s on a laptop.

## Development

```bash
npm ci
npm run check    # icons, prettier, tsc, eslint, vitest
npm run build    # dist/main.js
npm run package  # headlamp-platform-engineering-toolkit-<version>.tar.gz
npm start        # watch mode for Headlamp desktop development
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and [docs/TESTING.md](docs/TESTING.md)
for the test strategy and the lab scenarios used for validation.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). This project is independent and not
affiliated with the Headlamp or Kubernetes projects.
