# One Workshop plugin for the device

A publisher can ship a reviewed device entry for a signed Workshop listing. The browser, CLI, TUI, daemon and MCP load the same Cordis model. The user's active account and city determine which listings are installed, enabled and approved.

## Add an entry

1. Sign the Workshop listing with the existing publishing tools. The app ID is `appId(publisherDID, shortName)`. The record CID identifies the signed version, including its code and grants.
2. Place the TypeScript entry at `packages/bundle-device/src/workshop/<app-id>/<listing-cid>/index.ts`. Export `name`, `version` and `apply(ctx)`. Declare service dependencies in `inject` and permissions in `grants`. The loader checks the module against its listing. Run `node scripts/check-deps.ts --write` if dependencies change.
3. Use `defineCommands` for actions. Provide `model.<name>` with `{ sources, commands }`. Include schemas, documentation, effects and confirmation requirements. Keep state in the model. Use effects for cleanup.
4. Build the page and run `npm run build:cli` with the entry present. Install and enable the matching listing in Workshop. New device builds discover the entry automatically. The source CLI reads the same source directory. The CLI package contains lazy chunks for the entries included at build time.
5. Run `pol <name> --schema` to inspect the commands. The TUI adds a `+ <title>` page and generates forms. MCP advertises the tool schemas through `tools/list`. If two publishers use the same short name, select the app ID or `<publisher DID>/<name>`. Use [the host tool registry](../../../svc-demos/README.md) for separately approved server-side Pi tools.

The [Ledger example](../../../../apps/web/test/workshop/dfbmtmog3yrdofxtudb6tcyzyx/bafyreia2uxfqwhmmqhbw373yaxyutqgzh3icj4soxojt2stdj3q4omwkaq/index.ts) implements a confirmed write and a reactive view. To check the browser, device and terminal integration, run these commands from the repository root.

```sh
npx vitest run --no-cache apps/web/test/workshop.test.ts apps/cli/test/cli-workshop-module.test.ts apps/cli/test/tui-tree.test.ts
npm run verify:static
```

## Add a client

For a React page, place [client/index.ts](../../../../apps/web/test/workshop/dfbmtmog3yrdofxtudb6tcyzyx/bafyreia2uxfqwhmmqhbw373yaxyutqgzh3icj4soxojt2stdj3q4omwkaq/client/index.ts) beside the model. Export the same name and version. Inject `slots` and `model.<name>`. Register `main` with the app name as its key. Use `<name>/<entry>` for other slots, such as `desk.widget`, and request each slot in the listing grants. Pol scopes page keys and widget IDs to the installed app. Only the browser loads the client. A model can also register a declarative `app.page` with `ctx.views.register`.

## Refresh an open MCP session

After initialization, request `tools/list` and `resources/list`. If an install, removal or account switch changes a list you read, Pol sends `notifications/tools/list_changed` or `notifications/resources/list_changed`. Request that list again to get the new entries. Pol compares only the schemas visible to your app filter and pass. Compact mode keeps a fixed set of tools.

## Runtime boundaries

Review each entry and its imports as executable application code. Device modules share the host's JavaScript environment. Their facades restrict Pol operations, and static checks catch direct use of ambient APIs. These checks cannot isolate arbitrary JavaScript in a shared realm.

Listings without an exact built-in entry use the downloaded factory in a Worker. Its command handlers are exposed through the same Cordis model. No downloaded text is evaluated on the page. A new CID needs its own reviewed entry to use the shared runtime. Keep the factory and module command contracts aligned for clients on older builds. An update needing more access waits for approval. Disabling, uninstalling or switching accounts releases the old plugin and its commands.
