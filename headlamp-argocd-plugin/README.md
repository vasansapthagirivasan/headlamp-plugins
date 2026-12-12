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
- Filters for **cluster**, **destination namespace** and **project**, plus search across name,
  repository, path, namespace and labels. All filters live in the URL, so a filtered view can be
  bookmarked or shared.
- Card or table view, sorted so broken and out-of-sync apps come first, with Sync and Refresh on
  every card. Apps being deleted are marked.
- **New application** form for a Git directory or a Helm chart, with a live YAML preview, a
  one-click example and the option to delete the deployed resources together with the app.

**Application page**

- Header with health, sync and counts of resources that are out of sync or not healthy.
- Summary: source (repository and commit links), destination, project, owning ApplicationSet,
  sync policy with retry settings, last sync, images and external URLs.
- Banner for a running sync, or for a failed one with the failing resources and a **Retry**
  button that repeats the last operation.
- **Tree**: Application → tracked resources → ReplicaSets / Jobs → **Pods**, with live health
  (computed from the objects, since Argo CD 3.x stores none per resource), ready counts and
  restarts. Search, _Problems only_, zoom. Clicking a node shows its details, images and **recent
  events**, with **Logs** for pods and a link to Headlamp's page for the object.
- **Pods**: every pod of the app with container states, restarts and the reason of the last crash,
  **CPU and memory** (when metrics-server is installed), node and age.
- **Logs** viewer: container picker, tail size, follow, previous (crashed) container, search with
  highlighting and only-matching lines, wrap, download.
- **Resources**: sortable table with sync, health, prune and live status.
- **History**: per-resource result of the last sync, every deployment with commit links, and
  **Redeploy** of an older revision (when automated sync is off).
- **Events** and **Manifest** (copy, or edit through Headlamp's editor).
- Actions: **Sync** (revision, prune, dry run, apply only, force, chosen resources only),
  **Refresh / Hard refresh**, **Auto-sync** (prune, self-heal), **Terminate** a running sync,
  **Delete** with the choice to delete the deployed resources too or keep them.

**Everywhere else in Headlamp**

- Pages for Deployments, Services, ConfigMaps and other objects show a **"Managed by Argo CD
  application X"** banner with that app's health and sync, linking back to the application.

**ApplicationSets and projects**

- ApplicationSets with their generators, template, errors and the health of the applications
  they generated.
- Projects with allowed repositories, destinations, resource allow and deny lists, roles, sync
  windows and the applications that use them.

**Built to stay fast and safe**

- Only the Kubernetes API, with the signed-in user's RBAC. Buttons for actions the user may not
  perform are hidden; one permission check per namespace, not per application.
- Live updates through watches, with a slow refetch as a safety net.
- Live objects are loaded only for the namespaces of the application being viewed.

### How it compares with the Argo CD web UI

|                                         | Argo CD UI           | This plugin                                    |
| --------------------------------------- | -------------------- | ---------------------------------------------- |
| Needs `argocd-server` + its own login   | yes                  | no, uses Kubernetes RBAC                       |
| Resource tree                           | yes                  | yes, down to pods with live status             |
| Pod logs                                | yes                  | yes, with search, previous container, download |
| Pod CPU / memory, restarts, last crash  | no                   | yes                                            |
| Shell, port-forward, YAML of any object | no                   | yes (Headlamp)                                 |
| See which app owns a Deployment         | no (from the object) | banner on every resource page                  |
| Cluster / namespace / state filters     | yes                  | yes, shareable through the URL                 |
| Retry a failed sync                     | yes                  | yes                                            |
| Rest of the cluster in the same UI      | no                   | yes (Headlamp)                                 |
| Live diff against Git                   | yes                  | no (needs the repo server; planned)            |

The trees go down to the pods only for applications that deploy into the cluster Headlamp is
looking at (`https://kubernetes.default.svc`). For applications that deploy to other clusters, the
plugin shows what Argo CD tracks, and you can add those clusters to Headlamp to inspect them.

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
        wget -qO- https://github.com/vasansapthagirivasan/headlamp-plugins/releases/download/argocd-v0.2.0/headlamp-argocd-plugin-0.2.0.tar.gz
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
refresh, auto-sync), `create` (new application) and `delete` on `applications`. Buttons are
hidden when the user lacks the permission.

## Development

```bash
npm install
npm start          # watch mode; copies every build into the local Headlamp desktop plugins dir
npm run check      # format, type-check, lint, unit tests
npm run build      # dist/main.js
npm run package    # headlamp-argocd-plugin-<version>.tar.gz
```

The logic is pure TypeScript in `src/model/` (status, filters, patches, tree building and
layout) and is unit tested. `src/components/` holds the React views.

Releasing: bump `version` in `package.json`, commit, then push a tag `argocd-v<version>`. The release
workflow runs the checks and attaches the tarball and its checksum to a GitHub release.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
