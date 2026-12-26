import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { type ActionErrorCode, type ActionOutcome, type CommandMap, type CommandRunContext, defineCommands, s } from "@pol/app-kit";
import type { description as agentDescription } from "@pol/contract/svc/demos";
import type { streamAgentView } from "@pol/device/agent-watch";
import { type Args, authorize, callService, fromHex, isValueMap, SvcError, secretKeySigner, type ValueMap } from "@pol/zu";
import { ConfigSecurityError, ConfigValidationError, nonEmptyEnv, readCliConfig, resolveConfigDataDir } from "./config-store.ts";
import { stringifyJson } from "./json-codec.ts";
import { identityFromScopedPass, type KeyringIdentity, loadDefaultKeyringIdentity } from "./keyring-auth.ts";
import { enforcePass, formatPassError, parsePass, type ScopedPass } from "./pass.ts";
import { containsControlChar } from "./shaping.ts";

interface AgentCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly fetch?: typeof fetch;
}

const AGENT_USAGE = `usage:
  pol host-agent start --host <url> --ask <prompt> [--key-file <file>] [--dir <path>] [--city <did>] [--id <key>] [--slot <main|fast|vision>] [--think] [--max-steps <n>] [--watch] [--json]
  pol host-agent get --host <url> --job <id> [--after <entryId>] [--limit <n>] [--cursor <cursor>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol host-agent watch --host <url> --job <id> [--after <entryId>] [--interval <ms>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol host-agent approve --host <url> --job <id> --call <callId> (--allow | --deny) [--input <json>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol host-agent say --host <url> --job <id> --text <msg> [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol host-agent stop --host <url> --job <id> [--key-file <file>] [--dir <path>] [--city <did>] [--json]
  pol host-agent list --host <url> [--limit <n>] [--cursor <cursor>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]`;

const AGENT_SUB_USAGE: Readonly<Record<string, string>> = {
  start: `Usage: pol host-agent start --host <url> --ask <prompt> [--key-file <file>] [--dir <path>] [--city <did>] [--id <key>] [--slot <main|fast|vision>] [--think] [--max-steps <n>] [--watch] [--interval <ms>] [--json]

Start a new host agent job.`,
  get: `Usage: pol host-agent get --host <url> --job <id> [--after <entryId>] [--limit <n>] [--cursor <cursor>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Fetch current status and entries for an agent job.`,
  watch: `Usage: pol host-agent watch --host <url> --job <id> [--after <entryId>] [--interval <ms>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Stream entries for an agent job until it reaches a terminal state.`,
  approve: `Usage: pol host-agent approve --host <url> --job <id> --call <callId> (--allow | --deny) [--input <json>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Approve or deny a pending tool call for an agent job.`,
  say: `Usage: pol host-agent say --host <url> --job <id> --text <msg> [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Send a follow-up message to an agent job.`,
  stop: `Usage: pol host-agent stop --host <url> --job <id> [--key-file <file>] [--dir <path>] [--city <did>] [--json]

Stop a running agent job.`,
  list: `Usage: pol host-agent list --host <url> [--limit <n>] [--cursor <cursor>] [--key-file <file>] [--dir <path>] [--city <did>] [--json]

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
    io.stderr(`pol host-agent: ${messageKey}`);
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

interface AgentOptions {
  readonly city?: string;
  readonly identity?: KeyringIdentity;
  readonly fromKeyring?: boolean;
  readonly fetch?: typeof fetch;
  readonly stream?: typeof streamAgentView | undefined;
}

interface AgentEntry {
  readonly entryId: number;
  readonly kind: string;
  readonly at: number;
  readonly requestId?: string;
  readonly text?: string;
  readonly mode?: string;
  readonly callId?: string;
  readonly tool?: string;
  readonly isError?: boolean;
  readonly data?: string;
}

interface AgentJobDetail {
  readonly job: string;
  readonly state: string;
  readonly steps: number;
  readonly tokens: number;
  readonly model?: string;
  readonly text?: string;
  readonly error?: string;
  readonly pending?: { readonly callId: string; readonly tool: string; readonly input: string };
  readonly entries: readonly AgentEntry[];
  readonly hasMoreBefore?: boolean;
  readonly nextCursor?: string;
}

function isMissingEndpointResponse(res: Response): boolean {
  if (res.status !== 404) return false;
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  return res.headers.get("x-zu-svc-missing") === "1" || !ct.includes("application/cbor");
}

function trackMissingEndpoint(baseFetch: typeof fetch): {
  readonly fetch: typeof fetch;
  readonly isMissing: () => boolean;
  readonly reset: () => void;
} {
  let missing = false;
  return {
    fetch: async (input, init) => {
      const res = await baseFetch(input, init);
      if (isMissingEndpointResponse(res)) missing = true;
      return res;
    },
    isMissing: () => missing,
    reset: () => {
      missing = false;
    },
  };
}

function isViewFallbackError(err: unknown, missingEndpoint: boolean): boolean {
  if (!(err instanceof SvcError)) return false;
  return err.status === 406 || (err.status === 404 && err.err === "none" && missingEndpoint);
}

function viewInput(job: string, after: number, limit?: number): ValueMap {
  return {
    job,
    ...(after > 0 ? { fromEntryId: after + 1 } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

function viewStateOf(res: ValueMap): string {
  if (isValueMap(res.meta)) return String(res.meta.state ?? "");
  return String(res.state ?? "");
}

async function invokeAgent(
  host: string,
  call: string,
  input: ValueMap,
  opts: AgentOptions,
  subscribe?: (authorization: string) => Promise<ValueMap | undefined>,
): Promise<ValueMap> {
  const send = async (auth: string | undefined): Promise<ValueMap> => {
    if (auth && subscribe) {
      const last = await subscribe(auth);
      if (!last) throw new Error("No job snapshot received.");
      return last;
    }
    return callService(host, "demos", call, input, {
      ...(opts.city !== undefined ? { to: opts.city } : {}),
      ...(auth !== undefined ? { authorization: auth } : {}),
      ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
    });
  };

  if (!opts.identity) {
    return send(undefined);
  }
  const auth = await authorize(
    opts.identity.did,
    host,
    secretKeySigner(opts.identity.secret),
    opts.identity.cap !== undefined ? { cap: opts.identity.cap } : undefined,
  );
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

async function invokeViewOrLegacyGet(
  host: string,
  job: string,
  after: number,
  opts: AgentOptions,
): Promise<{ readonly res: ValueMap; readonly legacy: boolean }> {
  const tracker = trackMissingEndpoint(opts.fetch ?? fetch);
  const trackedOpts: AgentOptions = { ...opts, fetch: tracker.fetch };
  try {
    const res = await invokeAgent(host, "view", viewInput(job, after), trackedOpts);
    return { res, legacy: false };
  } catch (err) {
    if (!isViewFallbackError(err, tracker.isMissing())) throw err;
    const res = await invokeAgent(host, "get", { job, after }, opts);
    return { res, legacy: true };
  }
}

function parseEntryCursor(raw: string | undefined): number | undefined {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return undefined;
  const match = /^(?:after:)?(\d+)$/.exec(trimmed);
  if (!match?.[1]) return Number.NaN;
  return Number.parseInt(match[1], 10);
}

async function fetchJobDetail(
  host: string,
  job: string,
  after: number,
  opts: AgentOptions,
  limit?: number,
  cursor?: string,
): Promise<AgentJobDetail> {
  const safeAfter = Math.max(0, Math.trunc(after));
  const hasPage = limit !== undefined || (cursor !== undefined && cursor.trim() !== "");
  const tracker = trackMissingEndpoint(opts.fetch ?? fetch);
  const trackedOpts: AgentOptions = { ...opts, fetch: tracker.fetch };

  if (!hasPage) {
    try {
      const res = await invokeAgent(host, "view", viewInput(job, safeAfter), trackedOpts);
      const entries = normalizeAgentEntries(res.entries).filter((entry) => entry.entryId > safeAfter);
      return normalizeAgentJobDetail(res, job, {
        entries,
        hasMoreBefore: Boolean(res.hasMoreBefore),
      });
    } catch (err) {
      if (!isViewFallbackError(err, tracker.isMissing())) throw err;
      const legacy = await invokeAgent(host, "get", { job, after: safeAfter }, opts);
      return normalizeAgentJobDetail(legacy, job);
    }
  }

  const cap = limit !== undefined ? Math.max(1, Math.min(200, Math.trunc(limit))) : 50;
  const parsedCursor = parseEntryCursor(cursor);
  try {
    const viewRes = await invokeAgent(host, "view", { job, limit: 1 }, trackedOpts);
    if (parsedCursor !== undefined && Number.isNaN(parsedCursor)) {
      return normalizeAgentJobDetail(viewRes, job, {
        entries: [],
        hasMoreBefore: Boolean(viewRes.hasMoreBefore),
      });
    }
    const afterEntryId = parsedCursor !== undefined ? Math.max(safeAfter, parsedCursor) : safeAfter;
    tracker.reset();
    const entriesRes = await invokeAgent(host, "entries", { job, afterEntryId, limit: cap }, trackedOpts);
    const pageEntries = normalizeAgentEntries(entriesRes.entries);
    const last = pageEntries.at(-1);
    const nextCursor = entriesRes.hasMoreAfter === true && last !== undefined ? String(last.entryId) : undefined;
    return normalizeAgentJobDetail(viewRes, job, {
      entries: pageEntries,
      hasMoreBefore: Boolean(entriesRes.hasMoreBefore),
      ...(nextCursor !== undefined ? { nextCursor } : {}),
    });
  } catch (err) {
    if (!isViewFallbackError(err, tracker.isMissing())) throw err;
    const legacy = await invokeAgent(host, "get", { job, after: safeAfter }, opts);
    return normalizeAgentJobDetail(legacy, job, {
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
  }
}

function entrySummary(entry: AgentEntry): string {
  const text = entry.text && entry.text.length > 0 ? entry.text : undefined;
  const tool = entry.tool && entry.tool.length > 0 ? entry.tool : undefined;
  const data = entry.data && entry.data.length > 0 ? entry.data : undefined;
  if (text) return tool ? `${tool} ${text}` : text;
  if (tool) return data ? `${tool} ${data}` : tool;
  return data ?? "";
}

function formatEntry(entry: AgentEntry): string {
  const body = entrySummary(entry);
  return body ? `[#${entry.entryId} ${entry.kind}] ${body}` : `[#${entry.entryId} ${entry.kind}]`;
}

function printJobDetail(detail: AgentJobDetail, jsonMode: boolean, io: AgentCliIo, includeText = true): void {
  if (jsonMode) {
    io.stdout(stringifyJson(detail));
    return;
  }
  for (const entry of detail.entries) io.stdout(formatEntry(entry));
  io.stdout(`job=${detail.job} state=${detail.state} steps=${detail.steps} tokens=${detail.tokens}`);
  if (detail.pending) {
    io.stdout(`approval required: call=${detail.pending.callId} tool=${detail.pending.tool} input=${detail.pending.input}`);
  }
  if (includeText && detail.text && detail.text.length > 0) io.stdout(detail.text);
  if (detail.error && detail.error.length > 0) io.stderr(`error: ${detail.error}`);
}

async function followJob(
  host: string,
  job: string,
  after: number,
  intervalMs: number,
  opts: AgentOptions,
  emit: (entry: AgentEntry) => void,
  signal = new AbortController().signal,
): Promise<AgentJobDetail> {
  signal.throwIfAborted();
  let cursor = Math.max(0, Math.trunc(after));
  const receiveEntries = (entries: readonly AgentEntry[]) => {
    for (const entry of entries) {
      if (entry.entryId <= cursor) continue;
      cursor = entry.entryId;
      emit(entry);
    }
  };
  const watchOptions: AgentOptions = { ...opts, fromKeyring: false };
  let useLegacyGet = false;
  let res: ValueMap;
  const { stream } = opts;
  if (stream && opts.identity && new URL(host).pathname === "/") {
    const tracker = trackMissingEndpoint(opts.fetch ?? fetch);
    const trackedOpts: AgentOptions = { ...watchOptions, fetch: tracker.fetch };
    const subscribe = (authorization: string) =>
      stream(
        {
          origin: host,
          ...(opts.city ? { city: opts.city } : {}),
          fetch: tracker.fetch,
          statement: async () => authorization,
          lifetime: signal,
          stopAtApproval: true,
        },
        viewInput(job, cursor) as Args<typeof agentDescription, "view">,
        (snap) => {
          receiveEntries(normalizeAgentEntries(snap.entries));
        },
      );
    try {
      res = await invokeAgent(host, "view", viewInput(job, cursor), trackedOpts, subscribe);
    } catch (err) {
      if (signal.aborted) throw err;
      if (err instanceof SvcError && err.status === 404 && err.err === "none" && tracker.isMissing()) {
        useLegacyGet = true;
        res = await invokeAgent(host, "get", { job, after: cursor }, watchOptions);
      } else if (err instanceof SvcError && err.status === 406) {
        const fallback = await invokeViewOrLegacyGet(host, job, cursor, watchOptions);
        useLegacyGet = fallback.legacy;
        res = fallback.res;
      } else {
        throw err;
      }
    }
  } else {
    const initial = await invokeViewOrLegacyGet(host, job, cursor, watchOptions);
    useLegacyGet = initial.legacy;
    res = initial.res;
  }

  while (true) {
    signal.throwIfAborted();
    if (useLegacyGet) {
      receiveEntries(normalizeAgentEntries(res.events));
      if (TERMINAL_STATES.has(String(res.state ?? ""))) return normalizeAgentJobDetail(res, job);
      await sleep(intervalMs, undefined, { signal });
      res = await invokeAgent(host, "get", { job, after: cursor }, watchOptions);
    } else {
      receiveEntries(normalizeAgentEntries(res.entries));
      if (TERMINAL_STATES.has(viewStateOf(res))) return normalizeAgentJobDetail(res, job);
      await sleep(intervalMs, undefined, { signal });
      res = await invokeAgent(host, "view", viewInput(job, cursor), watchOptions);
    }
  }
}

async function watchJob(
  host: string,
  job: string,
  startAfter: number,
  intervalMs: number,
  jsonMode: boolean,
  opts: AgentOptions,
  io: AgentCliIo,
): Promise<number> {
  const detail = await followJob(host, job, startAfter, intervalMs, opts, (entry) =>
    io.stdout(jsonMode ? stringifyJson(entry) : formatEntry(entry)),
  );
  printJobDetail({ ...detail, entries: [] }, jsonMode, io, false);
  return detail.state === "failed" ? 1 : 0;
}

function normalizeLeadingPassArgs(argv: readonly string[]): readonly string[] {
  if (argv[0] === "--pass" && argv.length >= 3) {
    return [...argv.slice(2), "--pass", argv[1] ?? ""];
  }
  if (typeof argv[0] === "string" && argv[0].startsWith("--pass=") && argv.length >= 2) {
    return [...argv.slice(1), argv[0]];
  }
  return argv;
}

export async function runAgentCli(
  rawArgv: readonly string[],
  io: AgentCliIo = { stdout: (line) => console.log(line), stderr: (line) => console.error(line) },
  stream?: typeof streamAgentView,
): Promise<number> {
  const argv = normalizeLeadingPassArgs(rawArgv);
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
    return emitAgentError("invalid", "Missing host-agent subcommand.", 'Run "pol host-agent --help" for usage.', false, jsonHint, io, 2);
  }

  const subHelp = AGENT_SUB_USAGE[sub];
  if (rest.includes("--help") || rest.includes("-h")) {
    if (subHelp) {
      io.stdout(subHelp);
      return 0;
    }
    return emitAgentError(
      "invalid",
      `Unknown host-agent subcommand "${sub}".`,
      'Run "pol host-agent --help" for usage.',
      false,
      jsonHint,
      io,
      2,
    );
  }

  if (!subHelp) {
    if (jsonHint) {
      return emitAgentError(
        "invalid",
        `Unknown host-agent subcommand "${sub}".`,
        'Run "pol host-agent --help" for usage.',
        false,
        true,
        io,
        2,
      );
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
        pass: { type: "string" },
        id: { type: "string" },
        ask: { type: "string" },
        slot: { type: "string" },
        think: { type: "boolean" },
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
        cursor: { type: "string" },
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
        isValidation ? 'Run "pol config list" or pass a valid --dir path.' : 'Run "pol host-agent --help" for usage.',
        false,
        jsonMode,
        io,
        2,
      );
    }

    const host = values.host ?? nonEmptyEnv(process.env.POL_HOST) ?? savedConfig.host;
    if (!host) {
      return emitAgentError(
        "invalid",
        "--host <url> is required.",
        `Run "pol host-agent ${sub} --help" for usage.`,
        false,
        jsonMode,
        io,
        2,
      );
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
    if (values.pass !== undefined && containsControlChar(values.pass)) {
      return emitAgentError(
        "invalid",
        "--pass contains invalid control characters.",
        "Pass a valid credential path or token to --pass.",
        false,
        jsonMode,
        io,
        2,
      );
    }

    let parsedPass: ScopedPass | undefined;
    if (values.pass !== undefined) {
      try {
        parsedPass = parsePass(values.pass);
      } catch (err) {
        return emitAgentError("forbidden", formatPassError(err), "Provide a valid cap/grant assistant credential.", false, jsonMode, io, 1);
      }
    }

    const effectiveCity = values.city ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city ?? parsedPass?.city;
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

    let identity: KeyringIdentity | undefined = identityFromScopedPass(parsedPass);
    let fromKeyring = false;
    if (!identity) {
      if (parsedPass) {
        const check = await enforcePass(parsedPass, "host-agent", sub);
        if (!check.ok) {
          return emitAgentError(check.error.code, check.error.messageKey, check.error.nextStep ?? "", false, jsonMode, io, 1);
        }
      }
      identity = values["key-file"] ? loadIdentity(values["key-file"]) : await loadDefaultKeyringIdentity(values.dir);
      fromKeyring = !values["key-file"] && identity !== undefined;
    }
    const callOpts = {
      stream,
      ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
      ...(identity !== undefined ? { identity, ...(fromKeyring ? { fromKeyring: true } : {}) } : {}),
      ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
    };

    if (sub === "start") {
      if (!values.ask) {
        return emitAgentError(
          "invalid",
          "--ask <prompt> is required.",
          'Run "pol host-agent start --help" for usage.',
          false,
          jsonMode,
          io,
          2,
        );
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
          ...(maxSteps !== undefined ? { maxSteps } : {}),
        },
        callOpts,
      );
      if (values.watch) {
        const interval = values.interval !== undefined ? Math.max(50, Number.parseInt(values.interval, 10) || 400) : 400;
        return await watchJob(host, String(res.job), 0, interval, jsonMode, callOpts, io);
      }
      io.stdout(jsonMode ? stringifyJson(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "get") {
      if (!values.job) {
        return emitAgentError("invalid", "--job <id> is required.", 'Run "pol host-agent get --help" for usage.', false, jsonMode, io, 2);
      }
      const after = values.after !== undefined ? Number.parseInt(values.after, 10) || 0 : 0;
      const limit = values.limit !== undefined ? Math.max(1, Math.min(200, Number.parseInt(values.limit, 10) || 50)) : undefined;
      const detail = await fetchJobDetail(host, values.job, after, callOpts, limit, values.cursor);
      printJobDetail(detail, jsonMode, io);
      return 0;
    }

    if (sub === "watch") {
      if (!values.job) {
        return emitAgentError("invalid", "--job <id> is required.", 'Run "pol host-agent watch --help" for usage.', false, jsonMode, io, 2);
      }
      const after = values.after !== undefined ? Number.parseInt(values.after, 10) || 0 : 0;
      const interval = values.interval !== undefined ? Math.max(50, Number.parseInt(values.interval, 10) || 400) : 400;
      return await watchJob(host, values.job, after, interval, jsonMode, callOpts, io);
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
          'Run "pol host-agent approve --help" for usage.',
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
          'Run "pol host-agent say --help" for usage.',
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
        return emitAgentError("invalid", "--job <id> is required.", 'Run "pol host-agent stop --help" for usage.', false, jsonMode, io, 2);
      }
      const res = await invokeAgent(host, "stop", { job: values.job }, callOpts);
      io.stdout(jsonMode ? stringifyJson(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    const cap = values.limit !== undefined ? Math.max(1, Math.min(100, Number.parseInt(values.limit, 10) || 20)) : 20;
    const cursorTrimmed = values.cursor?.trim() ?? "";
    const hasPagination = values.limit !== undefined || cursorTrimmed !== "";
    const fetchLimit = hasPagination ? 100 : cap;
    const res = await invokeAgent(host, "list", { limit: fetchLimit }, callOpts);
    const rawJobs = Array.isArray(res.jobs) ? (res.jobs as ValueMap[]) : [];
    const sliced = hasPagination
      ? paginateKeyedItems(rawJobs, cap, cursorTrimmed, (item) => String(item.job ?? ""))
      : { items: rawJobs.slice(0, cap), nextCursor: undefined };
    if (jsonMode) {
      io.stdout(
        stringifyJson({
          ...res,
          jobs: sliced.items,
          ...(sliced.nextCursor !== undefined ? { nextCursor: sliced.nextCursor } : {}),
        }),
      );
      return 0;
    }
    const jobs = sliced.items;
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
      isParseErr ? `Run "pol host-agent ${sub} --help" for usage.` : "Check network connectivity and key file.",
      !isParseErr,
      jsonHint,
      io,
      isParseErr ? 2 : 1,
    );
  }
}

export interface HostAgentCommandDefaults {
  readonly stream?: typeof streamAgentView | undefined;
  readonly getDataDir?: () => string | undefined;
  readonly getCity?: () => string | undefined;
  readonly getFetch?: () => typeof fetch | undefined;
}

function paginateKeyedItems<T>(
  all: readonly T[],
  cap: number | undefined,
  cursor: string | undefined,
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let startIndex = 0;
  if (trimmed !== "") {
    const matched = all.findIndex((item) => keyOf(item) === trimmed);
    if (matched >= 0) {
      startIndex = matched + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      startIndex = m?.[1] !== undefined ? Math.min(all.length, Number.parseInt(m[1], 10)) : all.length;
    }
  }
  const end = cap !== undefined ? startIndex + cap : undefined;
  const items = all.slice(startIndex, end);
  if (startIndex + items.length < all.length && items.length > 0) {
    const last = items[items.length - 1];
    return {
      items,
      nextCursor: last !== undefined ? keyOf(last) : String(startIndex + items.length),
    };
  }
  return { items };
}

function mapSvcActionCode(err: SvcError): { readonly code: ActionErrorCode; readonly retryable: boolean } {
  if (err.status === 401 || err.status === 403 || err.err === "deny") return { code: "forbidden", retryable: false };
  if (err.status === 404 || err.err === "none") return { code: "not_found", retryable: false };
  if (err.status === 400 || err.err === "bad") return { code: "invalid", retryable: false };
  if (err.status === 429 || err.status >= 500 || err.err === "busy" || err.err === "full") return { code: "unavailable", retryable: true };
  return { code: "unavailable", retryable: false };
}

function envPassOf(env: CommandRunContext | undefined): ScopedPass | undefined {
  if (!env || typeof env !== "object") return undefined;
  return (env as { readonly pass?: ScopedPass }).pass;
}

async function resolveAgentConnection(
  args: {
    readonly host?: string | undefined;
    readonly city?: string | undefined;
    readonly keyFile?: string | undefined;
    readonly pass?: string | undefined;
    readonly dir?: string | undefined;
  },
  defaults: HostAgentCommandDefaults,
  env?: CommandRunContext,
): Promise<
  | {
      readonly ok: true;
      readonly host: string;
      readonly callOpts: AgentOptions;
    }
  | Extract<ActionOutcome<never>, { readonly ok: false }>
> {
  const effectiveDir = args.dir ?? defaults.getDataDir?.();
  let savedConfig: ReturnType<typeof readCliConfig>;
  try {
    savedConfig = readCliConfig(resolveConfigDataDir(effectiveDir));
  } catch (err) {
    const isForbidden = err instanceof ConfigSecurityError;
    return {
      ok: false,
      error: {
        code: isForbidden ? "forbidden" : "invalid",
        retryable: false,
        messageKey: err instanceof Error ? err.message : String(err),
        nextStep: isForbidden
          ? "Remove any symlinks in the CLI data directory and retry."
          : 'Run "pol config list" or pass a valid dir path.',
      },
    };
  }

  const host = args.host?.trim() || nonEmptyEnv(process.env.POL_HOST) || savedConfig.host;
  if (!host) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "host",
        retryable: false,
        messageKey: "Target host http(s) URL is required.",
        nextStep: 'Pass "host" or configure a default host with "pol config set host <url>".',
      },
    };
  }
  if (containsControlChar(host)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "host",
        retryable: false,
        messageKey: "Host URL contains invalid control characters.",
        nextStep: "Pass a valid http(s) URL for host.",
      },
    };
  }
  let parsedHost: URL;
  try {
    parsedHost = new URL(host);
  } catch {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "host",
        retryable: false,
        messageKey: `Host must be a valid http(s) URL, got "${host}".`,
        nextStep: "Pass a valid http(s) URL for host.",
      },
    };
  }
  if (parsedHost.protocol !== "http:" && parsedHost.protocol !== "https:") {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "host",
        retryable: false,
        messageKey: `Host must use http or https, got "${parsedHost.protocol}".`,
        nextStep: "Pass a valid http(s) URL for host.",
      },
    };
  }

  let activePass: ScopedPass | undefined = envPassOf(env);
  if (args.pass !== undefined && args.pass.trim() !== "") {
    if (containsControlChar(args.pass)) {
      return {
        ok: false,
        error: {
          code: "invalid",
          field: "pass",
          retryable: false,
          messageKey: "Pass credential contains invalid control characters.",
          nextStep: "Pass a valid cap/grant assistant credential token or file path.",
        },
      };
    }
    try {
      activePass = parsePass(args.pass);
    } catch (err) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          field: "pass",
          retryable: false,
          messageKey: formatPassError(err),
          nextStep: "Provide a valid cap/grant assistant credential token or file.",
        },
      };
    }
  }

  const fallbackCity = defaults.getCity?.();
  const effectiveCity =
    args.city?.trim() ||
    nonEmptyEnv(process.env.POL_CITY) ||
    savedConfig.city ||
    (fallbackCity && fallbackCity !== "" ? fallbackCity : undefined) ||
    activePass?.city;
  if (effectiveCity !== undefined && containsControlChar(effectiveCity)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "city",
        retryable: false,
        messageKey: "City DID contains invalid control characters.",
        nextStep: "Pass a valid city DID.",
      },
    };
  }
  if (args.keyFile !== undefined && containsControlChar(args.keyFile)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "keyFile",
        retryable: false,
        messageKey: "Key file path contains invalid control characters.",
        nextStep: "Pass a valid JSON key file path.",
      },
    };
  }

  let identity: KeyringIdentity | undefined = identityFromScopedPass(activePass);
  let fromKeyring = false;
  if (!identity) {
    if (args.keyFile !== undefined && args.keyFile.trim() !== "") {
      try {
        identity = loadIdentity(args.keyFile.trim());
      } catch (err) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "keyFile",
            retryable: false,
            messageKey: err instanceof Error ? err.message : String(err),
            nextStep: "Provide a readable JSON key file containing string fields did and hex secret.",
          },
        };
      }
    } else {
      identity = await loadDefaultKeyringIdentity(effectiveDir);
      fromKeyring = identity !== undefined;
    }
  }

  const fetchImpl = defaults.getFetch?.();
  return {
    ok: true,
    host,
    callOpts: {
      stream: defaults.stream,
      ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
      ...(identity !== undefined ? { identity, ...(fromKeyring ? { fromKeyring: true } : {}) } : {}),
      ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
    },
  };
}

function catchAgentCallError(err: unknown): ActionOutcome<never> {
  if (err instanceof SvcError) {
    const mapped = mapSvcActionCode(err);
    return {
      ok: false,
      error: {
        code: mapped.code,
        retryable: mapped.retryable,
        messageKey: `${err.err} (${err.status}): ${err.message}`,
        nextStep: "Verify host URL, job ID, and credentials.",
      },
    };
  }
  return {
    ok: false,
    error: {
      code: "unavailable",
      retryable: true,
      messageKey: err instanceof Error ? err.message : String(err),
      nextStep: "Check host network connectivity and retry.",
    },
  };
}

const agentEntrySchema = s.object({
  entryId: s.int(),
  kind: s.string(64),
  at: s.int(),
  requestId: s.optional(s.string(256)),
  text: s.optional(s.string(200_000)),
  mode: s.optional(s.string(64)),
  callId: s.optional(s.string(256)),
  tool: s.optional(s.string(256)),
  isError: s.optional(s.boolean()),
  data: s.optional(s.string(200_000)),
});

const agentPendingSchema = s.object({
  callId: s.string(256),
  tool: s.string(256),
  input: s.string(200_000),
});

const agentJobDetailSchema = s.object({
  job: s.string(256),
  state: s.string(64),
  steps: s.int(),
  tokens: s.int(),
  model: s.optional(s.string(256)),
  text: s.optional(s.string(200_000)),
  error: s.optional(s.string(20_000)),
  pending: s.optional(agentPendingSchema),
  entries: s.array(agentEntrySchema, 10_000),
  hasMoreBefore: s.optional(s.boolean()),
  nextCursor: s.optional(s.string(256)),
});

const agentJobSummarySchema = s.object({
  job: s.string(256),
  state: s.string(64),
  ask: s.string(100_000),
  steps: s.int(),
  tokens: s.int(),
  model: s.optional(s.string(256)),
  createdAt: s.int(),
  updatedAt: s.int(),
});

function normalizeAgentEntries(raw: unknown): readonly AgentEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentEntry[] = [];
  for (const item of raw) {
    if (!isValueMap(item)) continue;
    out.push({
      entryId: Math.trunc(Number(item.entryId ?? item.seq ?? 0)),
      kind: String(item.kind ?? ""),
      at: Math.trunc(Number(item.at ?? 0)),
      ...(typeof item.requestId === "string" && item.requestId.length > 0 ? { requestId: item.requestId } : {}),
      ...(typeof item.text === "string" ? { text: item.text } : {}),
      ...(typeof item.mode === "string" && item.mode.length > 0 ? { mode: item.mode } : {}),
      ...(typeof item.callId === "string" && item.callId.length > 0 ? { callId: item.callId } : {}),
      ...(typeof item.tool === "string" && item.tool.length > 0 ? { tool: item.tool } : {}),
      ...(typeof item.isError === "boolean" ? { isError: item.isError } : {}),
      ...(typeof item.data === "string" ? { data: item.data } : {}),
    });
  }
  return out;
}

function normalizeAgentJobDetail(
  res: ValueMap,
  fallbackJob: string,
  opts: {
    readonly entries?: readonly AgentEntry[];
    readonly hasMoreBefore?: boolean;
    readonly nextCursor?: string;
    readonly limit?: number;
    readonly cursor?: string;
  } = {},
): AgentJobDetail {
  const meta = isValueMap(res.meta) ? res.meta : res;
  const sourceEntries = opts.entries ?? normalizeAgentEntries(isValueMap(res.meta) ? res.entries : res.events);
  const hasPage = opts.entries === undefined && (opts.limit !== undefined || (opts.cursor !== undefined && opts.cursor.trim() !== ""));
  const cap = opts.limit !== undefined ? Math.max(1, Math.trunc(opts.limit)) : undefined;
  const paged = hasPage ? paginateKeyedItems(sourceEntries, cap, opts.cursor, (entry) => String(entry.entryId)) : { items: sourceEntries };
  const nextCursor = opts.nextCursor ?? paged.nextCursor;
  const hasMoreBefore = opts.hasMoreBefore ?? (typeof res.hasMoreBefore === "boolean" ? res.hasMoreBefore : undefined);
  const rawPending = isValueMap(res.pending) ? res.pending : undefined;
  return {
    job: typeof res.job === "string" && res.job !== "" ? res.job : fallbackJob,
    state: String(meta.state ?? ""),
    steps: Math.trunc(Number(meta.steps ?? 0)),
    tokens: Math.trunc(Number(meta.tokens ?? 0)),
    ...(typeof meta.model === "string" ? { model: meta.model } : {}),
    ...(typeof meta.text === "string" ? { text: meta.text } : {}),
    ...(typeof meta.error === "string" ? { error: meta.error } : {}),
    ...(rawPending
      ? {
          pending: {
            callId: String(rawPending.callId ?? ""),
            tool: String(rawPending.tool ?? ""),
            input: String(rawPending.input ?? ""),
          },
        }
      : {}),
    entries: paged.items,
    ...(hasMoreBefore !== undefined ? { hasMoreBefore } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

export function createHostAgentCommands(defaults: HostAgentCommandDefaults = {}): CommandMap {
  const connFields = {
    host: s.optional(s.doc(s.string(2048), "Target Pol host http(s) URL (falls back to POL_HOST or saved config.host)")),
    city: s.optional(s.doc(s.string(256), "Optional target city DID")),
    keyFile: s.optional(s.doc(s.string(4096), "Optional JSON key file containing did and hex secret")),
    pass: s.optional(s.doc(s.string(16384), "Optional cap/grant assistant credential token or file")),
    dir: s.optional(s.doc(s.string(4096), "Optional local CLI data directory for saved config and keyring lookup")),
  };

  return defineCommands({
    start: {
      doc: "Queue a new remote host agent job over zu-svc and return its job identifier.",
      effect: "write",
      args: s.object({
        ...connFields,
        ask: s.doc(s.text(100_000), "Prompt describing the task"),
        id: s.optional(s.doc(s.string(256), "Optional client idempotency key")),
        slot: s.optional(s.doc(s.oneOf("main", "fast", "vision"), "Optional AI router slot")),
        think: s.optional(s.doc(s.boolean(), "Enable model reasoning mode")),
        maxSteps: s.optional(s.doc(s.int(), "Optional positive step limit")),
      }),
      ret: s.object({
        job: s.string(256),
        state: s.string(64),
      }),
      errs: {
        invalid: "Host URL, prompt, or step limit is invalid.",
        forbidden: "Host rejected caller credentials or permissions.",
        unavailable: "Host agent service is unreachable or busy.",
      },
      async run(args, env?: CommandRunContext) {
        if (args.maxSteps !== undefined && args.maxSteps < 1) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "maxSteps",
              retryable: false,
              messageKey: "maxSteps must be a positive integer.",
              nextStep: "Pass a positive integer for maxSteps.",
            },
          };
        }
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const res = await invokeAgent(
            conn.host,
            "start",
            {
              ask: args.ask,
              ...(args.id !== undefined ? { id: args.id } : {}),
              ...(args.slot !== undefined ? { slot: args.slot } : {}),
              ...(args.think === true ? { think: true } : {}),
              ...(args.maxSteps !== undefined ? { maxSteps: args.maxSteps } : {}),
            },
            conn.callOpts,
          );
          return { ok: true, data: { job: String(res.job ?? ""), state: String(res.state ?? "") } };
        } catch (err) {
          return catchAgentCallError(err);
        }
      },
    },
    get: {
      doc: "Fetch current state and incremental entries for a host agent job.",
      effect: "read",
      args: s.object({
        ...connFields,
        job: s.doc(s.text(256), "Agent job identifier"),
        after: s.optional(s.doc(s.int(), "Return only entries with entryId greater than after")),
        limit: s.optional(s.doc(s.int(), "Maximum number of entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: agentJobDetailSchema,
      errs: {
        invalid: "Host URL or job identifier is invalid.",
        forbidden: "Caller is not permitted to inspect this job.",
        not_found: "Agent job was not found on the host.",
        unavailable: "Host agent service is unreachable.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const data = await fetchJobDetail(conn.host, args.job, args.after ?? 0, conn.callOpts, args.limit, args.cursor);
          return { ok: true, data };
        } catch (err) {
          return catchAgentCallError(err);
        }
      },
    },
    watch: {
      doc: "Follow a host agent job until it reaches a terminal or approval-waiting state.",
      effect: "read",
      args: s.object({
        ...connFields,
        job: s.doc(s.text(256), "Agent job identifier"),
        after: s.optional(s.doc(s.int(), "Initial entryId cursor")),
        intervalMs: s.optional(s.doc(s.int(), "Polling interval in milliseconds for older hosts")),
        limit: s.optional(s.doc(s.int(), "Maximum number of entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: agentJobDetailSchema,
      errs: {
        invalid: "Host URL or job identifier is invalid.",
        forbidden: "Caller is not permitted to watch this job.",
        not_found: "Agent job was not found on the host.",
        unavailable: "Host agent service is unreachable or watch was cancelled.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        const intervalMs = Math.max(50, args.intervalMs ?? 400);
        const collected: AgentEntry[] = [];
        try {
          const detail = await followJob(
            conn.host,
            args.job,
            args.after ?? 0,
            intervalMs,
            conn.callOpts,
            (entry) => {
              collected.push(entry);
              env?.emit?.({
                type: "agent_event",
                job: args.job,
                entryId: entry.entryId,
                seq: entry.entryId,
                kind: entry.kind,
                message: formatEntry(entry),
              });
            },
            env?.signal,
          );
          const hasPage = args.limit !== undefined || (args.cursor !== undefined && args.cursor.trim() !== "");
          const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
          const paged = hasPage ? paginateKeyedItems(collected, cap, args.cursor, (entry) => String(entry.entryId)) : { items: collected };
          return {
            ok: true,
            data: {
              ...detail,
              entries: paged.items,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        } catch (err) {
          if (env?.signal?.aborted) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: true,
                messageKey: "Agent watch was cancelled.",
                nextStep: "Re-run host-agent.get or host-agent.watch to inspect job state.",
              },
            };
          }
          return catchAgentCallError(err);
        }
      },
    },
    approve: {
      doc: "Approve or reject a pending tool call on a paused host agent job.",
      effect: "write",
      args: s.object({
        ...connFields,
        job: s.doc(s.text(256), "Agent job identifier"),
        callId: s.doc(s.text(256), "Pending tool call identifier"),
        allow: s.doc(s.boolean(), "Whether to approve the tool call"),
        input: s.optional(s.doc(s.string(200_000), "Optional JSON arguments overriding the proposed tool input")),
      }),
      ret: s.object({
        job: s.string(256),
        state: s.string(64),
      }),
      errs: {
        invalid: "Host URL, job identifier, or call identifier is invalid.",
        forbidden: "Caller is not permitted to approve this job.",
        not_found: "Agent job or pending tool call was not found.",
        unavailable: "Host agent service is unreachable.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const res = await invokeAgent(
            conn.host,
            "approve",
            {
              job: args.job,
              callId: args.callId,
              allow: args.allow,
              ...(args.input !== undefined ? { input: args.input } : {}),
            },
            conn.callOpts,
          );
          return { ok: true, data: { job: String(res.job ?? args.job), state: String(res.state ?? "") } };
        } catch (err) {
          return catchAgentCallError(err);
        }
      },
    },
    say: {
      doc: "Send a mid-run steering message or follow-up prompt to a host agent job.",
      effect: "write",
      args: s.object({
        ...connFields,
        job: s.doc(s.text(256), "Agent job identifier"),
        text: s.doc(s.text(100_000), "Message text to send"),
      }),
      ret: s.object({
        job: s.string(256),
        state: s.string(64),
      }),
      errs: {
        invalid: "Host URL, job identifier, or message text is invalid.",
        forbidden: "Caller is not permitted to message this job.",
        not_found: "Agent job was not found on the host.",
        unavailable: "Host agent service is unreachable.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const res = await invokeAgent(conn.host, "say", { job: args.job, text: args.text }, conn.callOpts);
          return { ok: true, data: { job: String(res.job ?? args.job), state: String(res.state ?? "") } };
        } catch (err) {
          return catchAgentCallError(err);
        }
      },
    },
    stop: {
      doc: "Request cancellation of a running or paused host agent job.",
      effect: "write",
      args: s.object({
        ...connFields,
        job: s.doc(s.text(256), "Agent job identifier"),
      }),
      ret: s.object({
        job: s.string(256),
        state: s.string(64),
      }),
      errs: {
        invalid: "Host URL or job identifier is invalid.",
        forbidden: "Caller is not permitted to stop this job.",
        not_found: "Agent job was not found on the host.",
        unavailable: "Host agent service is unreachable.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const res = await invokeAgent(conn.host, "stop", { job: args.job }, conn.callOpts);
          return { ok: true, data: { job: String(res.job ?? args.job), state: String(res.state ?? "") } };
        } catch (err) {
          return catchAgentCallError(err);
        }
      },
    },
    list: {
      doc: "List recent cloud agent jobs on the target Pol host with cursor pagination.",
      effect: "read",
      args: s.object({
        ...connFields,
        limit: s.optional(s.doc(s.int(), "Maximum number of jobs to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        jobs: s.array(agentJobSummarySchema, 1000),
        nextCursor: s.optional(s.string(256)),
      }),
      errs: {
        invalid: "Host URL or pagination parameters are invalid.",
        forbidden: "Host rejected caller credentials.",
        unavailable: "Host agent service is unreachable.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveAgentConnection(args, defaults, env);
        if (!conn.ok) return conn;
        const cap = args.limit !== undefined ? Math.max(1, Math.min(100, Math.trunc(args.limit))) : 20;
        const hasCursor = args.cursor !== undefined && args.cursor.trim() !== "";
        const fetchLimit = args.limit !== undefined || hasCursor ? 100 : Math.min(100, cap + 1);
        try {
          const res = await invokeAgent(conn.host, "list", { limit: fetchLimit }, conn.callOpts);
          const rawJobs = Array.isArray(res.jobs) ? (res.jobs as ValueMap[]) : [];
          const normalized = rawJobs.map((j) => ({
            job: String(j.job ?? ""),
            state: String(j.state ?? ""),
            ask: String(j.ask ?? ""),
            steps: Math.trunc(Number(j.steps ?? 0)),
            tokens: Math.trunc(Number(j.tokens ?? 0)),
            ...(typeof j.model === "string" ? { model: j.model } : {}),
            createdAt: Math.trunc(Number(j.createdAt ?? 0)),
            updatedAt: Math.trunc(Number(j.updatedAt ?? 0)),
          }));
          const paged = paginateKeyedItems(normalized, cap, args.cursor, (j) => j.job);
          return {
            ok: true,
            data: {
              jobs: paged.items,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        } catch (err) {
          return catchAgentCallError(err);
        }
      },
    },
  });
}
