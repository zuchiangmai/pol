import { type CommandMap, defineCommands, s } from "@pol/app-kit";
import { CliUsageError, extractGlobalFlags } from "./args.ts";
import type { CliSchemaResolver } from "./cli-runner.ts";
import { CONFIG_KEYS } from "./config-store.ts";
import { commandFlag } from "./flags.ts";
import type { AppCatalogMeta } from "./types.ts";

export type CompletionShell = "bash" | "zsh" | "fish";

export interface CompletionCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

const DEFAULT_IO: CompletionCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const BUILTIN_SUBCOMMANDS = [
  { name: "tui", summary: "Open the interactive terminal" },
  { name: "host-agent", summary: "Drive host agent jobs over zu-svc" },
  { name: "config", summary: "Read or update persistent CLI user defaults" },
  { name: "resume", summary: "Approve and execute a pending command token" },
  { name: "mcp", summary: "Start the stdio Model Context Protocol server" },
  { name: "svc", summary: "Inspect and call host zu-svc services" },
  { name: "host", summary: "Inspect, back up, verify, restore, copy, and sync host data directories" },
  { name: "pass", summary: "Issue, list, inspect, and revoke capability passes" },
  { name: "daemon", summary: "Manage local warm CLI daemon" },
  { name: "plugin", summary: "Scaffold, build, and check workshop plugins" },
  { name: "completion", summary: "Generate bash, zsh, or fish shell completions" },
] as const;

const GLOBAL_FLAGS = [
  "--help",
  "--version",
  "--list",
  "--schema",
  "--local",
  "--no-local",
  "--daemon",
  "--no-daemon",
  "--json",
  "--dry-run",
  "--fields",
  "--max-items",
  "--cursor",
  "--read-timeout-ms",
  "--idempotency-key",
  "--pass",
  "--dir",
  "--city",
  "--yes",
  "--input",
  "--out",
] as const;

export const HOST_AGENT_SUBS = ["start", "get", "watch", "approve", "say", "stop", "list"] as const;
export const AGENT_SUBS = ["status", "list", "open", "start", "approve", "say", "stop"] as const;
const CONFIG_SUBS = ["set", "get", "list", "unset"] as const;

const SVC_SUBS = ["list", "schema", "call"] as const;
export const HOST_SUBS = ["status", "backup", "verify", "restore", "copy", "push"] as const;
export const PASS_SUBS = ["grant", "list", "revoke", "inspect"] as const;
const DAEMON_SUBS = ["start", "status", "stop"] as const;
const PLUGIN_SUBS = ["init", "build", "check"] as const;
const COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const;

const COMPLETION_USAGE = `Usage: pol completion <bash|zsh|fish>

Generate shell completion script for pol.`;

const BUILTIN_NAMES = new Set<string>(BUILTIN_SUBCOMMANDS.map((entry) => entry.name));

export async function completionCandidates(
  words: readonly string[],
  resolver: Pick<CliSchemaResolver, "catalog" | "loadAppSchema" | "loadDynamicSchemas">,
): Promise<readonly string[]> {
  if (words.includes("--")) return [];
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(words);
  } catch (error) {
    if (error instanceof CliUsageError) return [];
    throw error;
  }
  const [app, verb] = flags.rest;
  const name = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
  if (app && (BUILTIN_NAMES.has(app) || !name.test(app))) return [];
  let entry = app ? await resolver.loadAppSchema(app) : undefined;
  if (!entry) {
    const installed = ((await resolver.loadDynamicSchemas?.(flags)) ?? []).filter((item) => item.installed && name.test(item.app));
    if (!app) {
      const defaults = words.length > 0 ? [...BUILTIN_NAMES, ...resolver.catalog.map((item) => item.app)] : [];
      return [...defaults, ...installed.map((item) => item.app)];
    }
    entry = installed.find((item) => item.app === app);
  }
  if (!entry) return [];
  if (!verb) return Object.keys(entry.commands).filter((key) => name.test(key));
  const command = Object.hasOwn(entry.commands, verb) ? entry.commands[verb] : undefined;
  const options: string[] = [];
  for (const [key, field] of Object.entries(command?.args.fields ?? {})) {
    if (!name.test(key)) continue;
    const flag = commandFlag(key);
    options.push(flag);
    if (key === "cursor") options.push("--arg-cursor");
    if (field.type === "boolean") options.push(`--no-${flag.slice(2)}`);
  }
  return options;
}

function escapeSingleQuoted(text: string): string {
  return text.replace(/'/g, "'\\''");
}

function renderBash(apps: readonly AppCatalogMeta[]): string {
  const builtins = BUILTIN_SUBCOMMANDS.map((entry) => entry.name).join(" ");
  const appNames = apps
    .filter((entry) => !BUILTIN_NAMES.has(entry.app))
    .map((entry) => entry.app)
    .join(" ");
  const flags = GLOBAL_FLAGS.join(" ");
  return `_pol_completions() {
  local cur prev cmd suggestions
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  cmd="\${COMP_WORDS[1]}"

  local builtins="${builtins}"
  local apps="${appNames}"
  local flags="${flags}"

  suggestions=$(printf '%s\\0' "\${COMP_WORDS[@]:1:COMP_CWORD-1}" | pol completion --candidates 2>/dev/null)
  if [[ \${COMP_CWORD} -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "\${builtins} \${apps} \${suggestions} \${flags}" -- "\${cur}") )
    return 0
  fi

  case "\${cmd}" in
    host-agent)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${HOST_AGENT_SUBS.join(" ")} --help --schema" -- "\${cur}") )
        return 0
      fi
      ;;
    agent)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${AGENT_SUBS.join(" ")} --help --schema" -- "\${cur}") )
        return 0
      fi
      ;;
    config)
      if [[ "\${prev}" == "--scope" ]]; then
        COMPREPLY=( $(compgen -W "device account" -- "\${cur}") )
        return 0
      fi
      suggestions="\${suggestions} --scope"
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${CONFIG_SUBS.join(" ")} --help" -- "\${cur}") )
        return 0
      fi
      if [[ \${COMP_CWORD} -eq 3 && ( "\${prev}" == "set" || "\${prev}" == "get" || "\${prev}" == "unset" ) ]]; then
        COMPREPLY=( $(compgen -W "${CONFIG_KEYS.join(" ")}" -- "\${cur}") )
        return 0
      fi
      ;;
    svc)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${SVC_SUBS.join(" ")} --help" -- "\${cur}") )
        return 0
      fi
      ;;
    host)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${HOST_SUBS.join(" ")} --help" -- "\${cur}") )
        return 0
      fi
      ;;
    pass)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${PASS_SUBS.join(" ")} --help --schema" -- "\${cur}") )
        return 0
      fi
      ;;
    daemon)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${DAEMON_SUBS.join(" ")} --help" -- "\${cur}") )
        return 0
      fi
      ;;
    plugin)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${PLUGIN_SUBS.join(" ")} --help" -- "\${cur}") )
        return 0
      fi
      ;;
    completion)
      if [[ \${COMP_CWORD} -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "${COMPLETION_SHELLS.join(" ")} --help" -- "\${cur}") )
        return 0
      fi
      ;;
  esac

  if [[ "\${cur}" == -* ]]; then
    suggestions="\${suggestions} \${flags}"
  fi
  COMPREPLY=( $(compgen -W "\${suggestions}" -- "\${cur}") )
}
complete -F _pol_completions pol`;
}

function renderZsh(apps: readonly AppCatalogMeta[]): string {
  const topItems = [
    ...BUILTIN_SUBCOMMANDS.map((entry) => `    '${entry.name}:${escapeSingleQuoted(entry.summary)}'`),
    ...apps.filter((entry) => !BUILTIN_NAMES.has(entry.app)).map((entry) => `    '${entry.app}:${escapeSingleQuoted(entry.summary)}'`),
  ].join("\n");
  const flagItems = GLOBAL_FLAGS.map((flag) => `    '${flag}'`).join("\n");
  return `#compdef pol

_pol() {
  local -a commands flags suggestions
  commands=(
${topItems}
  )
  flags=(
${flagItems}
  )

  suggestions=( \${(f)"$(printf '%s\\0' "\${(@)words[2,CURRENT-1]}" | pol completion --candidates 2>/dev/null)"} )
  if (( \${#suggestions} )); then
    compadd -- "\${suggestions[@]}"
  fi

  if (( CURRENT == 2 )); then
    _describe 'command' commands
    _describe 'flag' flags
    return
  fi

  case "\${words[2]}" in
    host-agent)
      if (( CURRENT == 3 )); then
        compadd -- ${HOST_AGENT_SUBS.join(" ")} --help --schema
        return
      fi
      ;;
    agent)
      if (( CURRENT == 3 )); then
        compadd -- ${AGENT_SUBS.join(" ")} --help --schema
        return
      fi
      ;;
    config)
      if [[ "\${words[CURRENT-1]}" == "--scope" ]]; then
        compadd -- device account
        return
      fi
      compadd -- --scope
      if (( CURRENT == 3 )); then
        compadd -- ${CONFIG_SUBS.join(" ")} --help
        return
      fi
      if (( CURRENT == 4 )) && [[ "\${words[3]}" == "set" || "\${words[3]}" == "get" || "\${words[3]}" == "unset" ]]; then
        compadd -- ${CONFIG_KEYS.join(" ")}
        return
      fi
      ;;
    svc)
      if (( CURRENT == 3 )); then
        compadd -- ${SVC_SUBS.join(" ")} --help
        return
      fi
      ;;
    host)
      if (( CURRENT == 3 )); then
        compadd -- ${HOST_SUBS.join(" ")} --help
        return
      fi
      ;;
    pass)
      if (( CURRENT == 3 )); then
        compadd -- ${PASS_SUBS.join(" ")} --help --schema
        return
      fi
      ;;
    daemon)
      if (( CURRENT == 3 )); then
        compadd -- ${DAEMON_SUBS.join(" ")} --help
        return
      fi
      ;;
    plugin)
      if (( CURRENT == 3 )); then
        compadd -- ${PLUGIN_SUBS.join(" ")} --help
        return
      fi
      ;;
    completion)
      if (( CURRENT == 3 )); then
        compadd -- ${COMPLETION_SHELLS.join(" ")} --help
        return
      fi
      ;;
  esac

  _describe 'flag' flags
}

compdef _pol pol`;
}

function renderFish(apps: readonly AppCatalogMeta[]): string {
  const lines: string[] = [
    "complete -c pol -f",
    "complete -c pol -a '(commandline -opc | tail -n +2 | string join0 | pol completion --candidates 2>/dev/null)'",
  ];
  for (const entry of BUILTIN_SUBCOMMANDS) {
    lines.push(`complete -c pol -n '__fish_use_subcommand' -a '${entry.name}' -d '${escapeSingleQuoted(entry.summary)}'`);
  }
  for (const entry of apps) {
    if (BUILTIN_NAMES.has(entry.app)) continue;
    lines.push(`complete -c pol -n '__fish_use_subcommand' -a '${entry.app}' -d '${escapeSingleQuoted(entry.summary)}'`);
  }
  for (const sub of HOST_AGENT_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from host-agent' -a '${sub}'`);
  }
  for (const sub of AGENT_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from agent' -a '${sub}'`);
  }
  for (const sub of CONFIG_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from config' -a '${sub}'`);
  }
  lines.push("complete -c pol -n '__fish_seen_subcommand_from config' -l scope -r -a 'device account'");
  for (const key of CONFIG_KEYS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from set get unset' -a '${key}'`);
  }
  for (const sub of SVC_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from svc' -a '${sub}'`);
  }
  for (const sub of HOST_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from host' -a '${sub}'`);
  }
  for (const sub of PASS_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from pass' -a '${sub}'`);
  }
  for (const sub of DAEMON_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from daemon' -a '${sub}'`);
  }
  for (const sub of PLUGIN_SUBS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from plugin' -a '${sub}'`);
  }
  for (const shell of COMPLETION_SHELLS) {
    lines.push(`complete -c pol -n '__fish_seen_subcommand_from completion' -a '${shell}'`);
  }
  for (const flag of GLOBAL_FLAGS) {
    lines.push(`complete -c pol -l '${flag.slice(2)}'`);
  }
  return lines.join("\n");
}

/** Renders a bash, zsh, or fish completion script for `pol` and the given app catalog. */
export function renderCompletion(shell: CompletionShell, apps: readonly AppCatalogMeta[] = []): string {
  if (shell === "bash") return renderBash(apps);
  if (shell === "zsh") return renderZsh(apps);
  return renderFish(apps);
}

/** Runs the `pol completion` subcommand using the provided app catalog. */
export function runCompletionCli(argv: readonly string[], io: CompletionCliIo = DEFAULT_IO, apps: readonly AppCatalogMeta[] = []): number {
  const [shell, extra] = argv;
  if (!shell) {
    io.stderr(COMPLETION_USAGE);
    return 2;
  }
  if (shell === "--help" || shell === "-h" || argv.includes("--help") || argv.includes("-h")) {
    io.stdout(COMPLETION_USAGE);
    return 0;
  }
  if (extra !== undefined) {
    io.stderr(`pol completion: unexpected argument "${extra}". Run "pol completion --help" for usage.`);
    return 2;
  }
  if (shell !== "bash" && shell !== "zsh" && shell !== "fish") {
    io.stderr(`pol completion: unsupported shell "${shell}". Expected bash, zsh, or fish.`);
    return 2;
  }
  io.stdout(renderCompletion(shell, apps));
  return 0;
}

export function createCompletionCommands(getApps: () => readonly AppCatalogMeta[] = () => []): CommandMap {
  return defineCommands({
    generate: {
      doc: "Generate a bash, zsh, or fish shell completion script for pol.",
      effect: "read",
      args: s.object({
        shell: s.doc(s.oneOf("bash", "zsh", "fish"), "Target shell (bash, zsh, or fish)"),
      }),
      ret: s.object({
        shell: s.oneOf("bash", "zsh", "fish"),
        script: s.string(500_000),
      }),
      errs: {
        invalid: "Unsupported shell; expected bash, zsh, or fish.",
      },
      async run(args) {
        return {
          ok: true,
          data: {
            shell: args.shell,
            script: renderCompletion(args.shell, getApps()),
          },
        };
      },
    },
  });
}
