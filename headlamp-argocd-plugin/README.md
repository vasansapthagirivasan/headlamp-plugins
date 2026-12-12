# Argo CD plugin for Headlamp

Argo CD inside [Headlamp](https://headlamp.dev): applications, a live resource tree down to the
pods, sync and rollback, ApplicationSets and projects, all in the same UI you already use for
the rest of the cluster.

It talks only to the **Kubernetes API** with your own Headlamp permissions. It does not need
`argocd-server`, an Argo CD account, a token or a port-forward. If you can read
`applications.argoproj.io`, the plugin works.

## Features

**Applications**

- Status tiles (Healthy, Progressing, Degraded, …, Synced, OutOfSync). Click a tile to filter.
- Search by name, repository, path, namespace or label, plus a project filter.
- Card view or table view, sorted so broken and out-of-sync apps come first.
- Sync and Refresh right on every card.
- **New application** form for a Git directory or a Helm chart, with a live YAML preview and a
  one-click guestbook example.

**Application page**

- A header with health and sync status, plus counts of resources that are out of sync or not
  healthy.
- A summary of the source (with links to the repository and commit), destination, project,
  owning ApplicationSet, sync policy, last sync, images and external URLs.
- A banner for a running or failed sync that lists the resources that failed.
- **Tree**: Application → tracked resources → ReplicaSets / Jobs → **Pods**, with each pod's
  status, ready count and restarts. Search, _Problems only_, zoom. Click a node to see its details
  and open it in Headlamp, where you get logs, a shell, events and YAML.
- **Resources**: a sortable table with sync, health and prune status.
- **History**: every deployment with links to its commit. **Redeploy** an old revision (when
  automated sync is off).
- **Events** and **Manifest** (copy, or edit through Headlamp's editor).
- Actions: **Sync** (revision, prune, dry run, apply only, force, chosen resources only),
  **Refresh / Hard refresh**, **Auto-sync on/off** (prune, self-heal), **Terminate** a running
  sync, and **Delete** (it warns when the resources finalizer will delete everything the app
  deployed).

**Everywhere else in Headlamp**

- Pages for Deployments, Services, ConfigMaps and other objects show a **"Managed by Argo CD
  application X"** banner with that app's health and sync, linking back to the application.

**ApplicationSets and projects**

- ApplicationSets with their generators, template, errors and the health of the applications
  they generated.
- Projects with allowed repositories, destinations, resource allow and deny lists, roles, sync
  windows and the applications that use them.

### How it compares with the Argo CD web UI

|                                       | Argo CD UI           | This plugin                         |
| ------------------------------------- | -------------------- | ----------------------------------- |
| Needs `argocd-server` + its own login | yes                  | no, uses Kubernetes RBAC            |
| Resource tree                         | yes                  | yes, down to pods with live status  |
| Logs / shell / events of a pod        | logs                 | logs, shell, events, port-forward   |
| See which app owns a Deployment       | no (from the object) | banner on every resource page       |
| Rest of the cluster in the same UI    | no                   | yes (Headlamp)                      |
| Live diff against Git                 | yes                  | no (needs the repo server; planned) |

The trees go down to the pods only for applications that deploy into the cluster Headlamp is
looking at (`https://kubernetes.default.svc`). For applications that deploy to other clusters, the
plugin shows what Argo CD tracks, and you can add those clusters to Headlamp to inspect them.

## Install

The release tarball contains a `headlamp-argocd-plugin/` folder with `main.js` and
`package.json`. Headlamp loads every folder in its plugins directory.

### Headlamp in Kubernetes (Helm chart)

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
        wget -qO- https://github.com/vasansapthagirivasan/headlamp-plugins/releases/download/argocd-v0.1.0/headlamp-argocd-plugin-0.1.0.tar.gz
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
(`argoproj.io`), and on pods, replicasets and jobs for the tree. Actions need `patch` (sync,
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
