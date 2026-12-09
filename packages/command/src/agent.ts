import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { authorize, callService, fromHex, SvcError, secretKeySigner, type ValueMap } from "@pol/zu";
import { ConfigSecurityError, ConfigValidationError, nonEmptyEnv, readCliConfig, resolveConfigDataDir } from "./config-store.ts";
import { stringifyJson } from "./json-codec.ts";
import { type KeyringIdentity, loadDefaultKeyringIdentity } from "./keyring-auth.ts";
import { containsControlChar } from "./shaping.ts";

interface AgentCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly fetch?: typeof fetch;
}

const AGENT_USAGE = `usage:
  pol agent start --host <url> --ask <prompt> [--key-file <file>] [--dir <path>] [--city <did>] [--id <key>] [--slot <main|fast|vision>] [--sandbox] [--think] [--max-steps <n>] [--watch] [--json]
  pol agent get --host <url> --job <id> [--after <seq>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol agent watch --host <url> --job <id> [--after <seq>] [--interval <ms>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol agent approve --host <url> --job <id> --call <callId> (--allow | --deny) [--input <json>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol agent say --host <url> --job <id> --text <msg> [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol agent stop --host <url> --job <id> [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol agent list --host <url> [--limit <n>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]`;

const AGENT_SUB_USAGE: Readonly<Record<string, string>> = {
  start: `Usage: pol agent start --host <url> --ask <prompt> [--key-file <file>] [--dir <path>] [--city <did>] [--id <key>] [--slot <main|fast|vision>] [--sandbox] [--think] [--max-steps <n>] [--watch] [--interval <ms>] [--json]

Start a new host agent job.`,
  get: `Usage: pol agent get --host <url> --job <id> [--after <seq>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Fetch current status and events for an agent job.`,
  watch: `Usage: pol agent watch --host <url> --job <id> [--after <seq>] [--interval <ms>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Stream events for an agent job until it reaches a terminal state.`,
  approve: `Usage: pol agent approve --host <url> --job <id> --call <callId> (--allow | --deny) [--input <json>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Approve or deny a pending tool call for an agent job.`,
  say: `Usage: pol agent say --host <url> --job <id> --text <msg> [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Send a follow-up message to an agent job.`,
  stop: `Usage: pol agent stop --host <url> --job <id> [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Stop a running agent job.`,
  list: `Usage: pol agent list --host <url> [--limit <n>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

List recent agent jobs on the host.`,
};

const TERMINAL_STATES = new Set(["done", "waiting_approval", "stopped", "failed"]);

function emitAgentError(
  code: string,
  messageKey: string,
  nextStep: string,
  retryable: boolean,
  jsonMode: boolean,
  io: AgentCliIo,
  exitCode: number,
): number {
  if (jsonMode) {
    io.stdout(
      stringifyJson({
        ok: false,
        error: {
          code,
          retryable,
          messageKey,
          nextStep,
        },
      }),
    );
  } else {
    io.stderr(`pol agent: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

function mapSvcError(err: SvcError): { readonly code: string; readonly retryable: boolean } {
  if (err.status === 401 || err.status === 403 || err.err === "deny") return { code: "forbidden", retryable: false };
  if (err.status === 404 || err.err === "none") return { code: "not_found", retryable: false };
  if (err.status === 400 || err.err === "bad") return { code: "invalid", retryable: false };
  if (err.status === 429 || err.status >= 500 || err.err === "busy" || err.err === "full") return { code: "busy", retryable: true };
  return { code: err.err || "unavailable", retryable: false };
}

function loadIdentity(path: string): KeyringIdentity {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { did?: unknown; secret?: unknown };
  if (typeof parsed.did !== "string" || typeof parsed.secret !== "string") {
    throw new Error(`${path}: key file must contain string fields "did" and "secret"`);
  }
  return { did: parsed.did, secret: fromHex(parsed.secret) };
}

function isUnrecognizedKeyringAuthError(err: unknown): boolean {
  return (err instanceof SvcError && err.status === 401) || (err instanceof Error && err.name === "Unauthorized");
}

async function invokeAgent(
  host: string,
  call: string,
  input: ValueMap,
  opts: { readonly city?: string; readonly identity?: KeyringIdentity; readonly fromKeyring?: boolean; readonly fetch?: typeof fetch },
): Promise<ValueMap> {
  const send = (auth: string | undefined): Promise<ValueMap> =>
    callService(host, "agent", call, input, {
      ...(opts.city !== undefined ? { to: opts.city } : {}),
      ...(auth !== undefined ? { authorization: auth } : {}),
      ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
    });

  if (!opts.identity) {
    return send(undefined);
  }
  const auth = await authorize(opts.identity.did, host, secretKeySigner(opts.identity.secret));
  try {
    return await send(auth);
  } catch (err) {
    if (!opts.fromKeyring || !isUnrecognizedKeyringAuthError(err)) {
      throw err;
    }
    try {
      return await send(undefined);
    } catch (anonErr) {
      if (isUnrecognizedKeyringAuthError(anonErr)) {
        throw err;
      }
      throw anonErr;
    }
  }
}

function formatEvent(ev: ValueMap): string {
  const seq = Number(ev.seq ?? 0);
  const kind = String(ev.kind ?? "");
  const data = String(ev.data ?? "");
  return `[#${seq} ${kind}] ${data}`;
}

function printGetResult(res: ValueMap, jsonMode: boolean, io: AgentCliIo): void {
  if (jsonMode) {
    io.stdout(stringifyJson(res));
    return;
  }
  const events = Array.isArray(res.events) ? (res.events as ValueMap[]) : [];
  for (const ev of events) io.stdout(formatEvent(ev));
  const state = String(res.state ?? "");
  const steps = Number(res.steps ?? 0);
  const tokens = Number(res.tokens ?? 0);
  io.stdout(`job=${String(res.job)} state=${state} steps=${steps} tokens=${tokens}`);
  if (res.pending && typeof res.pending === "object" && !Array.isArray(res.pending)) {
    const pending = res.pending as ValueMap;
    io.stdout(`approval required: call=${String(pending.callId)} tool=${String(pending.tool)} input=${String(pending.input)}`);
  }
  if (typeof res.text === "string" && res.text.length > 0) io.stdout(res.text);
  if (typeof res.error === "string" && res.error.length > 0) io.stderr(`error: ${res.error}`);
}

async function watchJob(
  host: string,
  job: string,
  startAfter: number,
  intervalMs: number,
  jsonMode: boolean,
  opts: { readonly city?: string; readonly identity?: KeyringIdentity; readonly fromKeyring?: boolean; readonly fetch?: typeof fetch },
  io: AgentCliIo,
): Promise<number> {
  let cursor = startAfter;
  while (true) {
    const res = await invokeAgent(host, "get", { job, after: cursor }, opts);
    const events = Array.isArray(res.events) ? (res.events as ValueMap[]) : [];
    for (const ev of events) {
      const seq = Number(ev.seq ?? 0);
      if (seq > cursor) cursor = seq;
      io.stdout(jsonMode ? stringifyJson(ev) : formatEvent(ev));
    }
    const state = String(res.state ?? "");
    if (TERMINAL_STATES.has(state)) {
      if (jsonMode) {
        io.stdout(stringifyJson({ ...res, events: [] }));
      } else {
        io.stdout(`job=${job} state=${state} steps=${Number(res.steps ?? 0)} tokens=${Number(res.tokens ?? 0)}`);
        if (res.pending && typeof res.pending === "object" && !Array.isArray(res.pending)) {
          const pending = res.pending as ValueMap;
          io.stdout(`approval required: call=${String(pending.callId)} tool=${String(pending.tool)} input=${String(pending.input)}`);
        }
        if (typeof res.error === "string" && res.error.length > 0) io.stderr(`error: ${res.error}`);
      }
      return state === "failed" ? 1 : 0;
    }
    await sleep(intervalMs);
  }
}

/** Runs the `pol agent` subcommand against a host zu-svc endpoint. */
export async function runAgentCli(
  argv: readonly string[],
  io: AgentCliIo = { stdout: (line) => console.log(line), stderr: (line) => console.error(line) },
): Promise<number> {
  const [sub, ...rest] = argv;
  const jsonHint = argv.includes("--json");

  if (!sub) {
    io.stderr(AGENT_USAGE);
    return 2;
  }
  if (sub === "--help" || sub === "-h") {
    io.stdout(AGENT_USAGE);
    return 0;
  }
  if (sub.startsWith("-")) {
    return emitAgentError("invalid", "Missing agent subcommand.", 'Run "pol agent --help" for usage.', false, jsonHint, io, 2);
  }

  const subHelp = AGENT_SUB_USAGE[sub];
  if (rest.includes("--help") || rest.includes("-h")) {
    if (subHelp) {
      io.stdout(subHelp);
      return 0;
    }
    return emitAgentError("invalid", `Unknown agent subcommand "${sub}".`, 'Run "pol agent --help" for usage.', false, jsonHint, io, 2);
  }

  if (!subHelp) {
    if (jsonHint) {
      return emitAgentError("invalid", `Unknown agent subcommand "${sub}".`, 'Run "pol agent --help" for usage.', false, true, io, 2);
    }
    io.stderr(AGENT_USAGE);
    return 2;
  }

  try {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        host: { type: "string" },
        city: { type: "string" },
        dir: { type: "string" },
        "key-file": { type: "string" },
        id: { type: "string" },
        ask: { type: "string" },
        slot: { type: "string" },
        think: { type: "boolean" },
        sandbox: { type: "boolean" },
        "max-steps": { type: "string" },
        watch: { type: "boolean" },
        job: { type: "string" },
        after: { type: "string" },
        interval: { type: "string" },
        call: { type: "string" },
        allow: { type: "boolean" },
        deny: { type: "boolean" },
        input: { type: "string" },
        text: { type: "string" },
        limit: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });

    const jsonMode = values.json === true;
    if (values.help === true) {
      io.stdout(subHelp);
      return 0;
    }

    let savedConfig: ReturnType<typeof readCliConfig>;
    try {
      savedConfig = readCliConfig(resolveConfigDataDir(values.dir));
    } catch (err) {
      if (err instanceof ConfigSecurityError) {
        return emitAgentError("forbidden", err.message, "Remove any symlinks in the CLI data directory and retry.", false, jsonMode, io, 1);
      }
      const isValidation = err instanceof ConfigValidationError;
      return emitAgentError(
        "invalid",
        err instanceof Error ? err.message : String(err),
        isValidation ? 'Run "pol config list" or pass a valid --dir path.' : 'Run "pol agent --help" for usage.',
        false,
        jsonMode,
        io,
        2,
      );
    }

    const host = values.host ?? nonEmptyEnv(process.env.POL_HOST) ?? savedConfig.host;
    if (!host) {
      return emitAgentError("invalid", "--host <url> is required.", `Run "pol agent ${sub} --help" for usage.`, false, jsonMode, io, 2);
    }
    if (containsControlChar(host)) {
      return emitAgentError(
        "invalid",
        "--host contains invalid control characters.",
        "Pass a valid http(s) URL to --host.",
        false,
        jsonMode,
        io,
        2,
      );
    }
    let parsedHost: URL;
    try {
      parsedHost = new URL(host);
    } catch {
      return emitAgentError(
        "invalid",
        `--host must be a valid http(s) URL, got "${host}".`,
        "Pass a valid http(s) URL to --host.",
        false,
        jsonMode,
        io,
        2,
      );
    }
    if (parsedHost.protocol !== "http:" && parsedHost.protocol !== "https:") {
      return emitAgentError(
        "invalid",
        `--host must use http or https, got "${parsedHost.protocol}".`,
        "Pass a valid http(s) URL to --host.",
        false,
        jsonMode,
        io,
        2,
      );
    }

    const effectiveCity = values.city ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city;
    if (effectiveCity !== undefined && containsControlChar(effectiveCity)) {
      return emitAgentError(
        "invalid",
        "--city contains invalid control characters.",
        "Pass a valid city DID to --city.",
        false,
        jsonMode,
        io,
        2,
      );
    }
    if (values["key-file"] !== undefined && containsControlChar(values["key-file"])) {
      return emitAgentError(
        "invalid",
        "--key-file contains invalid control characters.",
        "Pass a valid key file path to --key-file.",
        false,
        jsonMode,
        io,
        2,
      );
    }

    const identity = values["key-file"] ? loadIdentity(values["key-file"]) : await loadDefaultKeyringIdentity(values.dir);
    const fromKeyring = !values["key-file"] && identity !== undefined;
    const callOpts = {
      ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
      ...(identity !== undefined ? { identity, ...(fromKeyring ? { fromKeyring: true } : {}) } : {}),
      ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
    };

    if (sub === "start") {
      if (!values.ask) {
        return emitAgentError("invalid", "--ask <prompt> is required.", 'Run "pol agent start --help" for usage.', false, jsonMode, io, 2);
      }
      const maxSteps = values["max-steps"] !== undefined ? Number.parseInt(values["max-steps"], 10) : undefined;
      if (maxSteps !== undefined && (!Number.isFinite(maxSteps) || maxSteps < 1)) {
        return emitAgentError(
          "invalid",
          "--max-steps must be a positive integer.",
          "Pass a positive integer to --max-steps.",
          false,
          jsonMode,
          io,
          2,
        );
      }
      const res = await invokeAgent(
        host,
        "start",
        {
          ask: values.ask,
          ...(values.id !== undefined ? { id: values.id } : {}),
          ...(values.slot !== undefined ? { slot: values.slot } : {}),
          ...(values.think === true ? { think: true } : {}),
          ...(values.sandbox === true ? { sandbox: true } : {}),
          ...(maxSteps !== undefined ? { maxSteps } : {}),
        },
        callOpts,
      );
      if (values.watch) {
        const interval = values.interval !== undefined ? Math.max(50, Number.parseInt(values.interval, 10) || 400) : 400;
        return watchJob(host, String(res.job), 0, interval, jsonMode, callOpts, io);
      }
      io.stdout(jsonMode ? stringifyJson(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "get") {
      if (!values.job) {
        return emitAgentError("invalid", "--job <id> is required.", 'Run "pol agent get --help" for usage.', false, jsonMode, io, 2);
      }
      const after = values.after !== undefined ? Number.parseInt(values.after, 10) || 0 : 0;
      const res = await invokeAgent(host, "get", { job: values.job, after }, callOpts);
      printGetResult(res, jsonMode, io);
      return 0;
    }

    if (sub === "watch") {
      if (!values.job) {
        return emitAgentError("invalid", "--job <id> is required.", 'Run "pol agent watch --help" for usage.', false, jsonMode, io, 2);
      }
      const after = values.after !== undefined ? Number.parseInt(values.after, 10) || 0 : 0;
      const interval = values.interval !== undefined ? Math.max(50, Number.parseInt(values.interval, 10) || 400) : 400;
      return watchJob(host, values.job, after, interval, jsonMode, callOpts, io);
    }

    if (sub === "approve") {
      if (
        !values.job ||
        !values.call ||
        (values.allow !== true && values.deny !== true) ||
        (values.allow === true && values.deny === true)
      ) {
        return emitAgentError(
          "invalid",
          "--job <id>, --call <callId>, and exactly one of --allow or --deny are required.",
          'Run "pol agent approve --help" for usage.',
          false,
          jsonMode,
          io,
          2,
        );
      }
      const res = await invokeAgent(
        host,
        "approve",
        {
          job: values.job,
          callId: values.call,
          allow: values.allow === true,
          ...(values.input !== undefined ? { input: values.input } : {}),
        },
        callOpts,
      );
      io.stdout(jsonMode ? stringifyJson(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "say") {
      if (!values.job || !values.text) {
        return emitAgentError(
          "invalid",
          "--job <id> and --text <msg> are required.",
          'Run "pol agent say --help" for usage.',
          false,
          jsonMode,
          io,
          2,
        );
      }
      const res = await invokeAgent(host, "say", { job: values.job, text: values.text }, callOpts);
      io.stdout(jsonMode ? stringifyJson(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "stop") {
      if (!values.job) {
        return emitAgentError("invalid", "--job <id> is required.", 'Run "pol agent stop --help" for usage.', false, jsonMode, io, 2);
      }
      const res = await invokeAgent(host, "stop", { job: values.job }, callOpts);
      io.stdout(jsonMode ? stringifyJson(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    const limit = values.limit !== undefined ? Number.parseInt(values.limit, 10) || 20 : 20;
    const res = await invokeAgent(host, "list", { limit }, callOpts);
    if (jsonMode) {
      io.stdout(stringifyJson(res));
      return 0;
    }
    const jobs = Array.isArray(res.jobs) ? (res.jobs as ValueMap[]) : [];
    if (jobs.length === 0) {
      io.stdout("no agent jobs");
      return 0;
    }
    for (const j of jobs) {
      io.stdout(`${String(j.job)}  ${String(j.state)}  steps=${Number(j.steps ?? 0)}  tokens=${Number(j.tokens ?? 0)}  ${String(j.ask)}`);
    }
    return 0;
  } catch (err) {
    if (err instanceof SvcError) {
      const mapped = mapSvcError(err);
      return emitAgentError(
        mapped.code,
        `${err.err} (${err.status}): ${err.message}`,
        "Verify host URL, job ID, and credentials.",
        mapped.retryable,
        jsonHint,
        io,
        1,
      );
    }
    const code = err !== null && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
    const isParseErr = code.startsWith("ERR_PARSE_ARGS_");
    return emitAgentError(
      isParseErr ? "invalid" : "unavailable",
      err instanceof Error ? err.message : String(err),
      isParseErr ? `Run "pol agent ${sub} --help" for usage.` : "Check network connectivity and key file.",
      !isParseErr,
      jsonHint,
      io,
      isParseErr ? 2 : 1,
    );
  }
}
