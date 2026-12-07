import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { authorize, callService, fromHex, SvcError, secretKeySigner, type ValueMap } from "@pol/zu";

interface AgentCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly fetch?: typeof fetch;
}

interface KeyIdentity {
  readonly did: string;
  readonly secret: string;
}

const AGENT_USAGE = `usage:
  pol agent start --host <url> --ask <prompt> [--key-file <file>] [--city <did>] [--id <key>] [--slot <main|fast|vision>] [--sandbox] [--think] [--max-steps <n>] [--watch] [--json]
  pol agent get --host <url> --job <id> [--after <seq>] [--key-file <file>] [--city <did>] [--json]
  pol agent watch --host <url> --job <id> [--after <seq>] [--interval <ms>] [--key-file <file>] [--city <did>] [--json]
  pol agent approve --host <url> --job <id> --call <callId> (--allow | --deny) [--input <json>] [--key-file <file>] [--city <did>] [--json]
  pol agent say --host <url> --job <id> --text <msg> [--key-file <file>] [--city <did>] [--json]
  pol agent stop --host <url> --job <id> [--key-file <file>] [--city <did>] [--json]
  pol agent list --host <url> [--limit <n>] [--key-file <file>] [--city <did>] [--json]`;

const TERMINAL_STATES = new Set(["done", "waiting_approval", "stopped", "failed"]);

function loadIdentity(path: string): KeyIdentity {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { did?: unknown; secret?: unknown };
  if (typeof parsed.did !== "string" || typeof parsed.secret !== "string") {
    throw new Error(`${path}: key file must contain string fields "did" and "secret"`);
  }
  return { did: parsed.did, secret: parsed.secret };
}

async function invokeAgent(
  host: string,
  call: string,
  input: ValueMap,
  opts: { readonly city?: string; readonly identity?: KeyIdentity; readonly fetch?: typeof fetch },
): Promise<ValueMap> {
  const auth = opts.identity ? await authorize(opts.identity.did, host, secretKeySigner(fromHex(opts.identity.secret))) : undefined;
  return callService(host, "agent", call, input, {
    ...(opts.city !== undefined ? { to: opts.city } : {}),
    ...(auth !== undefined ? { authorization: auth } : {}),
    ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
  });
}

function formatEvent(ev: ValueMap): string {
  const seq = Number(ev.seq ?? 0);
  const kind = String(ev.kind ?? "");
  const data = String(ev.data ?? "");
  return `[#${seq} ${kind}] ${data}`;
}

function printGetResult(res: ValueMap, jsonMode: boolean, io: AgentCliIo): void {
  if (jsonMode) {
    io.stdout(JSON.stringify(res));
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
  opts: { readonly city?: string; readonly identity?: KeyIdentity; readonly fetch?: typeof fetch },
  io: AgentCliIo,
): Promise<number> {
  let cursor = startAfter;
  while (true) {
    const res = await invokeAgent(host, "get", { job, after: cursor }, opts);
    const events = Array.isArray(res.events) ? (res.events as ValueMap[]) : [];
    for (const ev of events) {
      const seq = Number(ev.seq ?? 0);
      if (seq > cursor) cursor = seq;
      io.stdout(jsonMode ? JSON.stringify(ev) : formatEvent(ev));
    }
    const state = String(res.state ?? "");
    if (TERMINAL_STATES.has(state)) {
      if (jsonMode) {
        io.stdout(JSON.stringify({ ...res, events: [] }));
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

export async function runAgentCli(
  argv: readonly string[],
  io: AgentCliIo = { stdout: (line) => console.log(line), stderr: (line) => console.error(line) },
): Promise<number> {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "-h") {
    if (sub) io.stdout(AGENT_USAGE);
    else io.stderr(AGENT_USAGE);
    return sub ? 0 : 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(AGENT_USAGE);
    return 0;
  }

  try {
    const { values } = parseArgs({
      args: [...rest],
      options: {
        host: { type: "string" },
        city: { type: "string" },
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
      },
      strict: true,
    });

    const host = values.host;
    if (!host) {
      io.stderr("pol agent: --host <url> is required");
      return 2;
    }
    const identity = values["key-file"] ? loadIdentity(values["key-file"]) : undefined;
    const callOpts = {
      ...(values.city !== undefined ? { city: values.city } : {}),
      ...(identity !== undefined ? { identity } : {}),
      ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
    };
    const jsonMode = values.json === true;

    if (sub === "start") {
      if (!values.ask) {
        io.stderr("pol agent start: --ask <prompt> is required");
        return 2;
      }
      const maxSteps = values["max-steps"] !== undefined ? Number.parseInt(values["max-steps"], 10) : undefined;
      if (maxSteps !== undefined && (!Number.isFinite(maxSteps) || maxSteps < 1)) {
        io.stderr("pol agent start: --max-steps must be a positive integer");
        return 2;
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
      io.stdout(jsonMode ? JSON.stringify(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "get") {
      if (!values.job) {
        io.stderr("pol agent get: --job <id> is required");
        return 2;
      }
      const after = values.after !== undefined ? Number.parseInt(values.after, 10) || 0 : 0;
      const res = await invokeAgent(host, "get", { job: values.job, after }, callOpts);
      printGetResult(res, jsonMode, io);
      return 0;
    }

    if (sub === "watch") {
      if (!values.job) {
        io.stderr("pol agent watch: --job <id> is required");
        return 2;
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
        io.stderr("pol agent approve: --job <id>, --call <callId>, and exactly one of --allow or --deny are required");
        return 2;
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
      io.stdout(jsonMode ? JSON.stringify(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "say") {
      if (!values.job || !values.text) {
        io.stderr("pol agent say: --job <id> and --text <msg> are required");
        return 2;
      }
      const res = await invokeAgent(host, "say", { job: values.job, text: values.text }, callOpts);
      io.stdout(jsonMode ? JSON.stringify(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "stop") {
      if (!values.job) {
        io.stderr("pol agent stop: --job <id> is required");
        return 2;
      }
      const res = await invokeAgent(host, "stop", { job: values.job }, callOpts);
      io.stdout(jsonMode ? JSON.stringify(res) : `job=${String(res.job)} state=${String(res.state)}`);
      return 0;
    }

    if (sub === "list") {
      const limit = values.limit !== undefined ? Number.parseInt(values.limit, 10) || 20 : 20;
      const res = await invokeAgent(host, "list", { limit }, callOpts);
      if (jsonMode) {
        io.stdout(JSON.stringify(res));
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
    }

    io.stderr(AGENT_USAGE);
    return 2;
  } catch (err) {
    if (err instanceof SvcError) {
      io.stderr(`pol agent: ${err.err} (${err.status}): ${err.message}`);
      return 1;
    }
    const code = err !== null && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
    io.stderr(`pol agent: ${err instanceof Error ? err.message : String(err)}`);
    return code.startsWith("ERR_PARSE_ARGS_") ? 2 : 1;
  }
}
