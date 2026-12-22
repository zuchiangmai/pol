# pol

`pol` is a local-first, open-source implementation of the [Zu protocol](https://github.com/zuchiangmai/zu) (v0.3) in TypeScript, running in the browser and on Node.js. Any community can deploy `pol` as an independent city.

## Problem

Pop-up cities and co-living communities are periodic and fluid: people move from one community to another, while hosts, operators, and maintainers come and go. Yet the events, discussions, recordings, and archives a community produces are shared public memory meant to outlast any single gathering or machine.

Hosted platforms make shared spaces easy to run, but bind identity and history to one operator; when an instance shuts down, the commons disappears with it. Purely local tools keep files on a person's own machine, but have no shared layer for public records, curation, or collective governance.

`pol` explores a point between the two — a **cryptographic commons** — where keys and primary data belong to the person's device, and a shared public space is derived from self-certifying signed records over open protocols.

## Principles

- **People outlast communities.** Signing keys and personal data live on the person's own device. Moving between communities needs no permission from a host; offline use, host downtime, provider changes, or maintainer exit do not block local reads and writes.
- **Data outlasts applications (`view = f(records)`).** Durable state is a grow-only set of signed records; applications hold no proprietary store of their own, and each application is a pure projection over that set. Paths (`zu://<did>/<class>/<kind>/<key>`) name neither a domain nor an application, so deleting, forking, or replacing an application leaves the data intact.
- **Trusted third parties are security holes.** Every record is signed by its author with Ed25519 and addressed by content hash (CID). Whoever holds a record can verify it locally without trusting the transport or the host. A community host syncs, relays, and stores public records, and is never the root of trust.
- **Everything is a plugin; authority is explicit.** Neither the host nor the client has a privileged kernel; both are [Cordis](https://github.com/cordiverse/cordis) plugin trees. Workshop applications run without ambient authority (`fetch`, DOM, wall clock, signing keys)—`pol`-shipped apps share frozen platform modules while third-party apps run in opaque Web Worker sandboxes—receiving only narrow capability facades for the record types they are granted.

## How `pol` is put together

- **Records and cities.** Every person and every city has a DID (`did:zu` or `did:web`). A record is a signed `header` plus a DRISL-encoded `body` linked by CID. A city is not a special database: it is a DID that signs ordinary records, and a city's public data is the set of records whose `to` field names that city's DID.
- **Sync.** In the browser, IndexedDB holds the local store and a Service Worker caches the shell, so startup never waits on the network. Online, device and host pick a slice by `(by, to, type)`, reconcile range fingerprints over `/.well-known/zu-diff` (Negentropy v1), get missing blocks by CID over RASL, verify signatures locally, and subscribe to `zu-live` for new arrivals.
- **Runtime and host services.** Host (Node.js + SQLite) and client communicate solely through `/.well-known/zu-*`. The UI renders unidirectional data sources into DeepSeek Harness (`dsh`) slots. Work that needs external secrets or heavy compute — LLM calls, Soniox speech-to-text, image generation, headless screenshots, Social Layer sync — is exposed as typed host services (`zu-svc`).
- **Workshop plugins.** Plugins in daily use include `events` (calendar, RSVP, check-in), `curate`, `live` (audience prompts and synthesis), `tape` (event recording), `archive`, `plaza`, `garden` (`/@name` signed personal sites), `bulletin`, `embassy` (admissions and city roles), `health` (encrypted device-local SQLite), and `local` (peer-to-peer encrypted transfer over `iroh`).

## Related repositories

The stack is split into independent repositories coupled only by protocol specifications and signed records:

- [**zu**](https://github.com/zuchiangmai/zu) — Zu protocol specifications (v0.3 draft), written so other software can implement Zu without reading `pol`.
- [**did-method-zu**](https://github.com/4seas-community/did-method-zu) — the self-certifying, recoverable `did:zu` method (forked from `did:plc`) and the directory running at `https://plc.zuzalu.ink`.
- [**ZuTalk**](https://github.com/4seas-community/ZuTalk) — native desktop live multilingual subtitles and voice notes; writes signed Zu records and encrypted local audio, and archives transcripts to a city.
- **cclan** — declarative community node deployment on NixOS + `clan`, separating machine root access from the founder's city keys.

## Public cities

Each community operates its city independently over signed Zu records, and any public deployment can open a pull request to list its endpoint and city DID.

| City | Endpoint | City DID | Notes |
| --- | --- | --- | --- |
| [ZuChiangMai](https://zuchiangmai.com) | https://zuchiangmai.com | `did:zu:qhg2xyodgman7majdi4moqzt` | Permanent Zuzalu community hub |

## Ordering: causal and total

The long-term goal is to decentralize all state in the system, leaving no single operator as final authority.

In a distributed system, offline availability and strict global agreement cannot hold for the same state at once. `pol` splits state along its ordering requirements:

- **Causal state (`local-first`).** Notes, events, discussions, and archive items only need causal order (`prev` CID links). Writes happen locally offline; when two peers meet, sets merge without coordination through range-based set reconciliation.
- **Total-order state (on-chain long-term).** Key rotation and recovery, unique handles, city role changes and majority votes, and scarce quotas need everyone to agree on a single global sequence; neither an offline device nor causal order alone can settle concurrent conflicts. Long-term, total-order state lives on-chain under public consensus. In v0.3, the `did:zu` directory and the city host's governance chain order these records so that the boundary between causal state and total-order state is already explicit in the protocol.

## Open problems

- **On-chain total order and multi-signer city keys.** Moving total-order state from the `did:zu` directory and host chain onto a public chain — what goes on-chain, how fees are paid, and how public ordering coexists with member privacy — is not designed yet. A city's signing key is held by its host for now; threshold or multi-signer control is not implemented.
- **End-to-end encryption for shared spaces.** Outside device-only storage (`ctx.data`) and self-sealed records (`me/box`), record headers and bodies delivered to a host are plaintext. Group key agreement, key rotation, and collision-resistant fingerprints for private set reconciliation are not built yet.
- **Browser origin bounds and portability.** Web signing keys live in IndexedDB under the city's web origin and inherit same-origin risks if a domain changes hands. Full personal archive export (DASL CAR), cross-origin migration, and direct host-to-host / `iroh` inter-city sync are still unfinished.

## Layout and running

```text
apps/          cli (pol command and profile runner), web (browser shell and Service Worker)
packages/      core and client packages (@pol/*): zu, boot, host, device, contract, ui, client/*, app-kit
market/        workshop plugins (@pol-market/*), bundled for dsh platform sharing or Worker sandboxes
vendor/        pinned upstream sources (cordis, cordis-spec, cordis-group)
vectors/       protocol and sync test vectors
deploy/        node deployment configs
```

Requires Node.js `^24.22.3 || >=26.13.1` (the range DeepSeek Harness supports).

```sh
npm install
npm run dev       # local directory + host (--profile dev)
npm test          # unit and integration tests whose exact inputs have not already passed on this machine
npm run test:all  # every test, whatever passed before
npm run verify    # biome, tsc, entrypoints, UI rules, dep graph, commits, market compartments, tests
```

## Terminal

### Keep the CLI on your path

On Node.js `>=22.5.0`, install the standalone CLI directly from the latest
GitHub Release into a writable npm prefix on your path:

```sh
npm install --global https://github.com/zuchiangmai/pol/releases/latest/download/pol-cli.tgz
pol --version
pol --list
```

Or from a checkout with dependencies installed, build and install a local
standalone copy. Choose a new output filename and use a writable npm prefix on
your path.

```sh
npm run build:cli
npm run pack:cli -- --skip-build --tarball ./pol-cli.tgz
npm install --global ./pol-cli.tgz
pol --version
pol --list
```

Rebuild and reinstall the package to update that copy. For a development
checkout on macOS or Linux, you can link the launcher instead. From the
repository root, with `~/.local/bin` on your path and the name `pol` free, run

```sh
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/apps/cli/bin/pol.mjs" "$HOME/.local/bin/pol"
pol --version
```

To try the CLI in one shell session, see [Enable shell completion](#enable-shell-completion).

### Open the terminal interface

Run `npm run -s pol -- tui --city https://zuchiangmai.com` in a terminal.
With the CLI on your path, use `pol tui`. It uses the same city, data directory
and account as other Pol commands. Use `--local` to work offline.

Move with the arrow keys or `j` and `k`. Press Enter to open, Esc to go
back, `/` to search, `?` for keys and `q` to quit. Use `v` for a wider
reading view. Press `r` to refresh the current list.

To sign in, choose **Sign In** and paste the link into **Connect New Device**
on a device where you’re signed in. Check the city and account before
choosing **Allow**, then compare the numbers. This lets the terminal act as
your identity. Press Esc to cancel a pending sign-in.

**Accounts** lists this device’s identities. Select one to switch, or choose
**Add Account** when connected to a city URL. Switching clears the previous
account’s views and drafts. **Sign Out** keeps the account on this device.

**Settings** lists terminal defaults followed by the settings of enabled apps.
Open an app to inspect its settings commands. Each uses the same form, review
step and account as in **Commands**. Installing or disabling an app updates
the list. Press `r` to reload it.

**Save For** switches between **This Device** and **This Account** when
signed in. Device settings apply to everyone using this `--dir`. Account
settings stay in the same directory and follow the active account. Enter
edits City, Host or Read Timeout and toggles Local Mode or Daemon. Backspace
clears the selected override. City selects a city, while Host supplies the
endpoint for service and host-agent commands.

Flags take precedence over environment variables, then account settings,
then device defaults. Use `--no-local` to override offline mode. By default,
`pol config list` and `get` read the combined saved values, while `set`
and `unset` change device settings. Pass `--scope account` or `--scope device`
to select one layer. Restart the MCP session to apply new launch defaults.

```sh
pol config set readTimeoutMs 15000 --scope account
pol config list --scope account --json
pol config unset readTimeoutMs --scope account
```

**Read Timeout** controls how long an online read waits for city data. It
returns as soon as sync finishes. The default is 10,000 milliseconds, and
the accepted range is 1–60,000. A slow connection can still return partial
data. Look for `sync.settled: false` in JSON or MCP, or press `r` in the TUI.

```sh
pol config set readTimeoutMs 15000
pol events list --read-timeout-ms 20000 --json
pol config unset readTimeoutMs
```

The flag also works with `pol tui` and `pol mcp`. Use `POL_READ_TIMEOUT_MS`
to override the saved value for a shell session. Offline reads skip this wait.
Write and outbox timeouts stay unchanged.

**Settings → Hall** includes `preferences`, `setLanguage` and `setTheme`.
Terminal preferences live in this device directory. Language controls date
formatting. Use `auto` to follow the system and `default` or `mono` for
the terminal palette. Use the browser for developer mode and storage consent.

**Settings → Services** opens provider commands. Sign in to save choices,
personal AI settings and keys for that account. They stay encrypted on this
device. Changing the endpoint origin requires a new key or an empty key to
remove the old one.

### Reuse a process for repeated reads

Start a daemon and use matching directory, city and local mode settings.
This example reads local data only.

```sh
pol daemon start --local
pol daemon status
pol notes list --local --daemon --json
pol daemon stop
```

**Settings → Daemon** or `pol config set daemon true` tells future CLI
commands to prefer a matching process. Start and stop it explicitly.
**Daemon Status** shows the process state when you open Settings. Press
`r` to refresh it. If your shell sets `POL_DAEMON`, the Daemon row shows
that override beside the saved preference. A running daemon exits after
10 idle minutes by default.

Regular commands run directly when no daemon matches. Use `--no-daemon`
for a single direct call or `pol config unset daemon` to reset the preference.

### Plugin settings

Workshop plugins can expose a read named `settings` and writes named
`setSettings` or `resetSettings` through `defineCommands`. The terminal
discovers these names from the enabled app's schema. It also recognizes
`getSettings`, `updateSettings`, `preferences`, `getPreferences`,
`setPreferences`, `resetPreferences`, `setPref` and `configure`.
Bundled apps can instead export a typed `settingsCommands` array from
their command module to select and order existing commands.

Inspect `settings` in `pol <app> --schema`, MCP `pol.describe` or
`pol://schema/<app>`. The names are relative to that app and respect the
caller's scope. Listing settings runs no command. Each plugin validates
and saves its own values.

### Add a terminal page

Each running TUI mounts its pages on the CLI device's Cordis tree. Opening
a page or refreshing the catalog reuses that tree. Changing the target city
or offline mode closes the old profile before the next one starts.

Workshop apps get an entry and command forms from their enabled schema.
Install an app in **Workshop** and open its **+** entry to use its commands.
Disable or remove it to close its forms and withdraw the entry. No terminal
code from a Workshop bundle runs on the host.

A trusted terminal extension can contribute a custom page to the running
tree. Import `terminalPage` from [the terminal adapter](apps/cli/src/tui/tree.ts)
inside the CLI package. A plugin can mount the page in its `apply(ctx)`.

```ts
ctx.use(terminalPage({
  id: "CitySummary",
  title: "City summary",
  order: 15,
  async load({ get }) {
    const { data, status } = await get(["bulletin", "today"]);
    const count = typeof data.residents === "number" ? data.residents : "Unknown";
    return { kind: "detail", title: "City summary", status, lines: [`Residents  ${count}`] };
  },
}));
```

The page owns its title, optional search field and shortcut. Use `get` to
call the same commands as the CLI. Disposing the parent plugin removes its
page and shortcut, cancels pending work and closes any open form.

### Use a command in a script

Run `pol --list` to find apps, `pol events --schema` for the machine-readable
contract and `pol events update --help` for flags and a sample. From a checkout,
replace `pol` with `npm run -s pol --`.

```sh
pol events list --local --json --fields events.title,events.start --max-items 5
pol events update --event example --live false --local --dry-run --json
pol hall switch --arg-city example --local --dry-run --json
```

- A dry run checks arguments and any supplied pass. Access and current record
  state are checked when the command runs. Review confirmation prompts before
  using `--yes`. For a partial read, check `sync` in JSON or the warning on stderr.
- Use `--arg-city` for a command's own city while `--city` selects the runtime
  city. Help shows the `--arg-` prefix for other overlapping names. In
  `--input` JSON, use the original field names. Use `--input -` to read stdin.
- `--fields title` projects matching rows and keeps the surrounding response.
  Use `--fields events.title` to select only that list and its paging metadata.
- A plugin's `nextCursor` goes to `--cursor`. With `--max-items`, a numeric
  `--cursor` is an offset within the result. Use `--arg-cursor` to send a
  numeric token to the plugin and `meta.nextCursor` to continue a capped result.
- For byte fields, pass base64url or `@file` in a CLI flag or terminal form.
  In JSON and MCP, send `{"$bytes":"AQID"}`. Those clients never open an
  input file from a byte value.

### Enable shell completion

From the repository root with dependencies installed, run `npm run build:cli`.
The launcher uses source files when the bundle's inputs have changed.
Run both commands in the row for your shell to activate the CLI and
completion in this session. Check the result with `pol --json --list`.

| Shell | Put the launcher on the path | Load completion |
| --- | --- | --- |
| Zsh with completion enabled | `export PATH="$PWD/node_modules/.bin:$PATH"` | `source <(pol completion zsh)` |
| Bash | `export PATH="$PWD/node_modules/.bin:$PATH"` | `eval "$(pol completion bash)"` |
| Fish | `set -gx PATH "$PWD/node_modules/.bin" $PATH` | `pol completion fish \| source` |

Try Tab after `pol events ` or `pol events update --`. Completion reads the
active plugin catalog on each request. Put `--dir` or `--city` before the
app name to complete commands for a specific device or city. Installing or
disabling a plugin updates the suggestions without reloading the script.

### Run a Workshop plugin

1. Open **Workshop**, select an app and review **Install**. Press `i` to
   switch between available and installed apps. Installed apps have actions
   for enabling, disabling, updating and removing them.
2. Open an enabled third-party command plugin from its **+** menu shortcut
   or find it under **Commands**. Press Enter on a command to read its help.
3. Press Enter again to open options or run a read with no arguments. Enter
   edits a field or cycles through choices. Backspace omits a field. Use
   JSON for lists and maps. Press `x` to run or review. Writes require `y`
   after review. Commands marked **CLI** handle credentials separately.

### Make a plugin available in the terminal

```sh
pol plugin init demo-poll
cd demo-poll
pol plugin build
pol plugin check
```

Export `commands(ctx)` with `defineCommands` in `src/index.ts`, as in the
scaffold. Declare `doc`, `effect`, `args`, `ret` and a `run` handler for each
command. On an empty read, the CLI can show a hint from the return schema,
such as `ret: s.doc(s.object({ items: s.array(s.string()) }), "Add an item to get started.")`.
JSON responses keep the original data. Use `confirm` for actions that require approval. Publish the build
through the city’s normal Workshop process and install it on the device.
The TUI builds its menu and forms from the same command descriptions as
`pol demo-poll --schema` and MCP. No terminal code is needed. A plugin with
only a web page needs commands before it can run in the terminal.

Try `pol demo-poll status --json` in the same data directory or start
`pol mcp --apps demo-poll` and request `tools/list`. Refresh the MCP client’s
tool list after installing or disabling plugins. An explicit `--apps` filter
continues to limit which apps are visible.

See [AGENTS.md](AGENTS.md).
