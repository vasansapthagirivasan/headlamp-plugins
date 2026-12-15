# Argo CD plugin for Headlamp

Argo CD inside [Headlamp](https://headlamp.dev): applications, a live resource tree down to the
pods, sync and rollback, ApplicationSets and projects, all in the same UI you already use for
the rest of the cluster.

It talks only to the **Kubernetes API** with your own Headlamp permissions. It does not need
`argocd-server`, an Argo CD account, a token or a port-forward. If you can read
`applications.argoproj.io`, the plugin works.

## Features

**Applications dashboard**

- Status tiles that double as filters: Healthy, Progressing, Degraded, Suspended, Missing,
  Synced, OutOfSync, **Sync failed** and **Syncing**.
- **Cluster overview**: one chip per destination cluster with its app count and health mix.
- Filters for **cluster**, **destination namespace**, **project** and **auto-sync**, plus search
  across name, repository, path, namespace and labels. All filters live in the URL, so a filtered
  view can be bookmarked or shared.
- Card or table view with **sorting** (most urgent first, name, last sync, …), **favourites**,
  labels on the cards, and Sync / Refresh on every card.
- **Bulk refresh and sync** of the applications shown, with a result per application.
- **Fleet view**: when several Headlamp clusters run Argo CD, one switch lists the applications of
  all of them together.
- **New application** form: suggestions for repositories, paths, revisions, clusters and
  namespaces taken from what already exists; destination by URL or by name; warnings when the
  project does not allow the repository or destination (Argo CD's own rules); all sync options,
  retry, Helm and Kustomize parameters; edit as YAML before creating.

**Application page**

- Header with health, sync and counts of resources that are out of sync or not healthy; links to
  the owning ApplicationSet and to the parent application (app of apps).
- Summary: source (repository and commit links), destination, project, sync policy with retry
  settings, last sync, images and external URLs.
- Banners for a running or failed sync (with **Retry**) and for **sync windows** that currently
  block syncing, with the time they end.
- **Multi-cluster**: when the application deploys to another cluster that Headlamp knows (by name
  or API server URL), its live objects, pods, logs and events are read from that cluster.
- **Tree**: Application → tracked resources → ReplicaSets / Jobs → **Pods**, with live health
  (Argo CD 3.x stores none per resource), ready counts and restarts. Supporting objects
  (configuration, access, policy) are grouped and can be expanded; pods can be shown as squares;
  traffic links show Ingress → Service → workload. Child applications show their own health.
- **Resource drawer**: summary, **Live YAML** (never Secret contents), **Changes** (which field
  managers changed which fields and when, with changes made outside Argo CD called out), events,
  "used by" for ConfigMaps and Secrets, **Sync this resource** and **Restart** for workloads.
- **Pods**: container states, restarts and the reason of the last crash, CPU and memory, node and
  age, grouped by node with node usage; the app's **CPU and memory used against requests and
  limits** with sizing hints. Crash-looping pods count as degraded between restarts.
- **Logs** viewer: container picker, tail size, follow, previous (crashed) container, search with
  highlighting, wrap, download.
- **Resources**, **History** with **Roll back** to an older deployment (multi-source too),
  **Events** and **Manifest**.
- Actions: **Sync** (revision, prune, dry run, apply only, force, chosen resources only, with the
  application's sync options), **Refresh / Hard refresh**, **Auto-sync**, **Terminate**,
  **Delete** with or without the deployed resources.

**Resources page**

- Every resource tracked by every application in one searchable table, with kind, namespace,
  cluster and out-of-sync / to-prune filters. **Show pods** adds the pods of each application,
  read live from its cluster, with an _Unhealthy pods_ filter.

**Releases page**

- What version each application runs in this cluster, the version it replaced, when and how it
  was deployed, and the application's release notes link for that version, with **compare**
  links between the previous and the current commit for GitHub, GitLab, Bitbucket, Azure DevOps,
  Gitea, Gerrit, SourceHut and cgit (self-hosted servers can be named in the settings).
- Software and client columns read from labels, annotations or Helm values; filters for
  namespace, software, client and "changed in the last 24 h / 7 / 30 days"; a panel per
  application with its release history, the versions per workload and container, and its pods.

**Release inventory page**

- Every **HelmRelease** (`helm.toolkit.fluxcd.io`) in the cluster with its software, client,
  instance, chart and app version, the main container image, the previous version and when it
  was deployed, joined to the Deployments, StatefulSets and DaemonSets it created.
- **Running** says whether the workloads are really up (`Ready n/m`, `Progressing`,
  `No workload`, `No permission`, `Unknown`), separately from the release controller's
  **Status** (Healthy, Progressing, Failed, Suspended).
- **Runtime only** (on by default) hides releases that only create configuration (ConfigMaps,
  Secrets, RBAC); the footer counts them and calls out failing ones.
- Light on the API server: one namespace at a time by default (the first visit opens the one
  with the most releases), and only the workload lists the releases name, in Kubernetes Table
  format. A namespace costs 3 to 5 small calls; answers are reused for 45 seconds and the footer
  shows the calls of the last load. Pods are only read for the release whose panel is open.
- Software rules in the plugin settings name a software by chart, label, annotation or release
  name, and say where its client and instance are read from (`label:`, `annotation:`,
  `values:` of the inline values only).

**Everywhere else in Headlamp**

- Resource pages of objects deployed by Argo CD show a **"Managed by Argo CD application X"**
  banner under the title, with health, sync and what happens to manual changes.
- Resource lists (Deployments, Services, ConfigMaps, …) get an **Argo CD** column with the
  managing application, its health and sync. It can be turned off in the plugin settings.
- Headlamp's **Map** gets an _Argo CD applications_ source that links each application to its
  workloads, Services and Ingresses.

**ApplicationSets and projects**

- ApplicationSets with their generators, template, errors and the health of the applications
  they generated.
- Projects with allowed repositories, destinations, resource allow and deny lists, roles, sync
  windows and the applications that use them.

**Built to stay fast and safe**

- Only the Kubernetes API, with the signed-in user's RBAC. Buttons for actions the user may not
  perform are hidden. No argocd-server, no telemetry, no other network calls.
- Argo CD's repository and cluster credential Secrets are never read, and Secret contents are
  never shown.
- Live updates through watches, with a slow refetch as a safety net; live objects are loaded only
  for the namespaces of the application being viewed.

### How it compares with the Argo CD web UI

|                                          | Argo CD UI           | This plugin                                    |
| ---------------------------------------- | -------------------- | ---------------------------------------------- |
| Needs `argocd-server` + its own login    | yes                  | no, uses Kubernetes RBAC                       |
| Resource tree                            | yes                  | yes, down to pods with live status             |
| Pod logs                                 | yes                  | yes, with search, previous container, download |
| Pod CPU / memory, requests vs usage      | no                   | yes                                            |
| Shell, port-forward, YAML of any object  | no                   | yes (Headlamp)                                 |
| See which app owns an object             | no (from the object) | banner on resource pages, column in lists, map |
| Applications of several Argo CD installs | no                   | yes (fleet view)                               |
| Who changed a field outside Git          | no                   | yes (managed fields)                           |
| Diff against Git                         | yes                  | no: needs argocd-server's repo server          |

## Install

The release tarball contains a `headlamp-argocd-plugin/` folder with `main.js` and
`package.json`. Headlamp loads every folder in its plugins directory.

### Headlamp plugin catalog (Artifact Hub)

The plugin is published on [Artifact Hub](https://artifacthub.io/packages/search?kind=21&ts_query_web=argocd).
In Headlamp desktop open **Plugin Catalog**, search for "Argo CD" and install it. In-cluster,
list it in the Helm chart's plugin manager:

```yaml
pluginsManager:
  enabled: true
  configContent: |
    plugins:
      - name: headlamp-argocd-plugin
        source: https://artifacthub.io/packages/headlamp/vasansapthagirivasan-headlamp-plugins/headlamp-argocd-plugin
```

### Headlamp in Kubernetes (Helm chart, without Artifact Hub)

Add an init container that downloads the release into the plugins volume. With the chart's
plugin manager enabled (`pluginsManager.enabled: true`) that volume is called `plugins-dir`
and the manager keeps installing its own plugins next to this one:

```yaml
# extra values for the headlamp Helm chart
initContainers:
  - name: argocd-plugin
    image: alpine:3.20
    command:
      - sh
      - -c
      - >
        wget -qO- https://github.com/vasansapthagirivasan/headlamp-plugins/releases/download/argocd-v0.4.0/headlamp-argocd-plugin-0.4.0.tar.gz
        | tar xz -C /headlamp/plugins
    volumeMounts:
      - name: plugins-dir
        mountPath: /headlamp/plugins
```

Without the plugin manager, declare the volume yourself as well:

```yaml
config:
  pluginsDir: /headlamp/plugins
volumes:
  - name: plugins-dir
    emptyDir: {}
volumeMounts:
  - name: plugins-dir
    mountPath: /headlamp/plugins
```

### Headlamp desktop

Extract the tarball into the plugins directory and restart Headlamp:

| OS              | Plugins directory                                         |
| --------------- | --------------------------------------------------------- |
| Linux           | `~/.config/Headlamp/plugins/`                             |
| Linux (Flatpak) | `~/.var/app/io.kinvolk.Headlamp/config/Headlamp/plugins/` |
| macOS           | `~/Library/Application Support/Headlamp/plugins/`         |
| Windows         | `%APPDATA%\Headlamp\plugins\`                             |

### Permissions

The user needs `get`, `list` and `watch` on `applications`, `applicationsets` and `appprojects`
(`argoproj.io`); for the tree and the Pods tab also on pods, replicasets, jobs, deployments,
statefulsets, daemonsets, services, persistentvolumeclaims and events, `get` on `pods/log` for
logs and `list` on `pods.metrics.k8s.io` for CPU / memory. Lists the user may not read are simply
left out. Actions need `patch` (sync,
refresh, auto-sync, rollback), `create` (new application) and `delete` on `applications`;
**Restart** needs `patch` on the workload. Buttons are hidden when the user lacks the permission.
For applications that deploy to another cluster, the same read permissions are needed there.
The Release inventory page needs `list` on `helmreleases.helm.toolkit.fluxcd.io` and on
deployments, statefulsets and daemonsets in the namespaces shown; its row panel needs `get` on
those and `list` on pods. Namespaces the user may not read are reported as a partial view.

## Development

```bash
npm install
npm start          # watch mode; copies every build into the local Headlamp desktop plugins dir
npm run check      # format, type-check, lint, unit tests
npm run build      # dist/main.js
npm run package    # headlamp-argocd-plugin-<version>.tar.gz
```

The logic is pure TypeScript in `src/model/` (status, filters, patches, tree building and
layout) and is unit tested. `src/components/` holds the React views. The Release inventory
lives in `src/inventory/` (its model, API calls and views).

Releasing: bump `version` in `package.json`, commit, then push a tag `argocd-v<version>`. The release
workflow runs the checks and attaches the tarball and its checksum to a GitHub release.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
