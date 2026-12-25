# How Pol runs plugins

Each running host or device owns one Cordis tree. A city host provides records and services. A device owns the active account’s data and application models. Browsers and CLI processes share plugin code and command contracts.

## Starting a tree

[Profiles](packages/profiles/src/index.ts) compose layers for each runtime. [Boot](packages/boot/src/boot.ts) resolves rows through the tree’s [loader](packages/boot/src/loader.ts). [Group](vendor/cordis-group/README.md) owns child declarations. [Spec](vendor/cordis-spec/README.md) manages their instances.

| Profiles | Runtime and purpose |
| --- | --- |
| `host`, `dev` | Node runs city services and stores records in `host.sqlite`. |
| `device`, `page` | The browser runs [device plugins](packages/bundle-device/src/index.ts). The page adds UI slots and rendering. |
| `health` | The browser loads a separate health bundle and storage. |
| `cli`, `mcp`, `daemon` | Node adds [storage and command plugins](packages/bundle-cli/src/index.ts) to the device layer. |

The [kernel](vendor/cordis/README.md) combines the Cordis rc.15 module layout with DeepSeek Harness 4.2 lifecycle semantics. Fibers own listeners, services and child plugins. Disposal releases those resources. Configuration stays data. [Schemas](packages/boot/src/config.ts) validate changes. Plugins read volatile settings through `ref.get()`.

## Discovering commands

Apps use `defineCommands` to describe arguments, results, effects and handlers. [AppsService](packages/apps/src/index.ts) resolves an installed listing and activates its model. The model exposes `sources` and `commands`.

- Views subscribe to sources and invoke commands. The [device command bus](packages/apps/src/command-bus.ts) lets one plugin inspect and invoke another.
- The CLI, [TUI](apps/cli/src/tui/session.ts) and [MCP](packages/command/src/mcp.ts) use [CommandService](packages/command/src/service.ts). The TUI generates forms. MCP serves schemas through `tools/list`. Static CLI help can run before account selection.
- [Host plugins](packages/svc-city-mcp/src/index.ts) register commands with `ctx.tools.register`. Demos exposes authorized tools over the Pol MCP bridge. Unloading invalidates those tools. Device installation alone grants no host access.

[Workshop](packages/bundle-device/src/workshop/README.md) discovers bundled entries by app ID and signed listing CID. Matching plugins share the JavaScript environment regardless of publisher. The [facade](packages/boot/src/sandbox/facade.ts) restricts Pol operations. Downloaded factories without an exact bundled entry run in a Worker and expose the same model contract. Additional grants require approval.

The optional [client plugin](packages/apps/src/client.ts) attaches a page and approved widgets to DSH slots. It consumes the same model as the command bus. The app ID separates pages and badges from publishers using the same short name. A failed client can reload while its model stays active.

## Storing and synchronizing data

[One Pod per DID](packages/contract/src/pod.ts) holds records and files across cities. App queries, settings and installations follow the active city. [Node sessions](packages/bundle-cli/src/pod-session.ts) remount storage on account changes. Guests keep personal settings in memory. The [legacy reader](packages/device/src/node-legacy.ts) leaves unassigned drafts and files in place.

[RecordClient](packages/device/src/records.ts) serves local reads and stores pending writes. [SyncService](packages/device/src/sync.ts) reconciles record sets with [Negentropy](packages/zu/src/negentropy.ts), fetches missing records and delivers writes. Live notifications can trigger a sync.

[LinkService](packages/device/src/link.ts) tracks connectivity and transports requests. [HostLink](packages/device/src/host-link.ts) discovers city services and calls them directly. Service calls need no set reconciliation.
