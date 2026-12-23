import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  type ActionErrorCode,
  type ActionOutcome,
  type CommandMap,
  type CommandRunContext,
  defineCommands,
  type Schema,
  s,
} from "@pol/app-kit";
import {
  argsOf,
  authorize,
  callService,
  type Description,
  descriptionProblem,
  fromHex,
  fromJson,
  isCallName,
  isServiceName,
  listServices,
  retOf,
  SvcError,
  secretKeySigner,
  toJsonSchema,
  type ValueMap,
} from "@pol/zu";
import { readStdinSync } from "./cli-runner.ts";
import { ConfigSecurityError, ConfigValidationError, nonEmptyEnv, readCliConfig, resolveConfigDataDir } from "./config-store.ts";
import { formatHumanData, formatTable } from "./format.ts";
import { normalizeForJson, stringifyJson } from "./json-codec.ts";
import { identityFromScopedPass, type KeyringIdentity, loadDefaultKeyringIdentity } from "./keyring-auth.ts";
import { enforcePass, formatPassError, parsePass, type ScopedPass } from "./pass.ts";
import { containsControlChar, parseCursorFlag, parseFieldsFlag, parseMaxItemsFlag, type ShapingMeta, shapeOutputData } from "./shaping.ts";

export interface SvcCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly readStdin?: () => string;
  readonly fetch?: typeof fetch;
  readonly isTTY?: boolean;
}

const DEFAULT_IO: SvcCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  readStdin: readStdinSync,
  isTTY: Boolean(process.stdout.isTTY),
};

const SVC_USAGE = `Usage:
  pol svc list --host <url> [--limit <n>] [--cursor <cursor>] [--city <did>] [--key-file <file>] [--dir <path>] [--json]
  pol svc schema <service> --host <url> [--city <did>] [--key-file <file>] [--dir <path>] [--json]
  pol svc call <service> <call> --host <url> [--input <json|->] [--dry-run] [--fields <a,b>] [--max-items <n>] [--cursor <offset>] [--key-file <file>] [--city <did>] [--dir <path>] [--json]

Inspect and call host zu-svc services.`;

const SVC_SUB_USAGE: Readonly<Record<string, string>> = {
  list: `Usage: pol svc list --host <url> [--limit <n>] [--cursor <cursor>] [--city <did>] [--key-file <file>] [--dir <path>] [--json]

List services advertised by a Pol host at /.well-known/zu-svc.`,
  schema: `Usage: pol svc schema <service> --host <url> [--city <did>] [--key-file <file>] [--dir <path>] [--json]

Convert a host service description into JSON Schema for each call.`,
  call: `Usage: pol svc call <service> <call> --host <url> [--input <json|->] [--dry-run] [--fields <a,b>] [--max-items <n>] [--cursor <offset>] [--key-file <file>] [--city <did>] [--dir <path>] [--json]

Call any host zu-svc service endpoint with optional JSON input, dry-run validation, and output shaping.`,
};

function emitError(
  code: string,
  messageKey: string,
  nextStep: string,
  retryable: boolean,
  jsonMode: boolean,
  io: SvcCliIo,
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
    io.stderr(`pol svc: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

function loadIdentity(path: string): KeyringIdentity {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { did?: unknown; secret?: unknown };
  if (typeof parsed.did !== "string" || parsed.did.trim() === "" || typeof parsed.secret !== "string" || parsed.secret.trim() === "") {
    throw new Error(`${path}: key file must contain non-empty string fields "did" and "secret"`);
  }
  return { did: parsed.did, secret: fromHex(parsed.secret) };
}

function isUnrecognizedKeyringAuthError(err: unknown): boolean {
  return (err instanceof SvcError && err.status === 401) || (err instanceof Error && err.name === "Unauthorized");
}

async function runWithOptionalKeyringAuth<T>(
  identity: KeyringIdentity | undefined,
  fromKeyring: boolean,
  host: string,
  fn: (authorization: string | undefined) => Promise<T>,
): Promise<T> {
  if (!identity) {
    return fn(undefined);
  }
  const auth = await authorize(
    identity.did,
    host,
    secretKeySigner(identity.secret),
    identity.cap !== undefined ? { cap: identity.cap } : undefined,
  );
  try {
    return await fn(auth);
  } catch (err) {
    if (!fromKeyring || !isUnrecognizedKeyringAuthError(err)) {
      throw err;
    }
    try {
      return await fn(undefined);
    } catch (anonErr) {
      if (isUnrecognizedKeyringAuthError(anonErr)) {
        throw err;
      }
      throw anonErr;
    }
  }
}

function validateHostUrl(host: string): string {
  if (containsControlChar(host)) {
    throw new Error("--host contains invalid control characters");
  }
  let parsed: URL;
  try {
    parsed = new URL(host);
  } catch {
    throw new Error(`--host must be a valid http(s) URL, got "${host}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`--host must use http or https, got "${parsed.protocol}"`);
  }
  return host;
}

function mapSvcError(err: SvcError): { readonly code: string; readonly retryable: boolean } {
  if (err.status === 401 || err.status === 403 || err.err === "deny") return { code: "forbidden", retryable: false };
  if (err.status === 404 || err.err === "none") return { code: "not_found", retryable: false };
  if (err.status === 400 || err.err === "bad") return { code: "invalid", retryable: false };
  if (err.status === 429 || err.status >= 500 || err.err === "busy" || err.err === "full") return { code: "busy", retryable: true };
  return { code: err.err || "unavailable", retryable: false };
}

function formatTruncationNote(meta: ShapingMeta | undefined): string | undefined {
  if (!meta?.truncated || !meta.truncatedArrays) return undefined;
  const parts = Object.entries(meta.truncatedArrays).map(([key, info]) => `${key}: ${info.shown}/${info.total}`);
  return parts.length > 0 ? `(truncated ${parts.join(", ")})` : undefined;
}

function readInputObject(raw: string, io: SvcCliIo): Record<string, unknown> {
  const text = raw === "-" ? (io.readStdin ? io.readStdin() : readStdinSync()) : raw;
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("--input must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function formatSchemaHuman(
  service: string,
  specCid: string,
  doc: string | undefined,
  calls: Readonly<
    Record<
      string,
      {
        readonly doc?: string;
        readonly anon?: boolean;
        readonly args: Record<string, unknown>;
        readonly ret: Record<string, unknown>;
        readonly errs?: Record<string, string>;
      }
    >
  >,
): string {
  const lines = [doc ? `${service} — ${doc}` : service, `spec: ${specCid}`, ""];
  const entries = Object.entries(calls);
  if (entries.length === 0) {
    lines.push("Calls: (none)");
    return lines.join("\n");
  }
  lines.push("Calls:");
  for (const [name, info] of entries) {
    const tag = info.anon ? "anon" : "auth";
    const summary = info.doc ? `  ${info.doc}` : "";
    lines.push(`  ${name} [${tag}]${summary}`);
    const props =
      info.args.properties && typeof info.args.properties === "object" && !Array.isArray(info.args.properties)
        ? Object.keys(info.args.properties as Record<string, unknown>)
        : [];
    const req = Array.isArray(info.args.required) ? new Set(info.args.required.map(String)) : new Set<string>();
    if (props.length > 0) {
      const formatted = props.map((p) => (req.has(p) ? `${p}*` : p)).join(", ");
      lines.push(`    args: ${formatted}`);
    }
  }
  return lines.join("\n");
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

/** Runs the `pol svc` subcommand to inspect and call host zu-svc endpoints. */
export async function runSvcCli(rawArgv: readonly string[], io: SvcCliIo = DEFAULT_IO): Promise<number> {
  const argv = normalizeLeadingPassArgs(rawArgv);
  const [sub, ...rest] = argv;
  const jsonHint = argv.includes("--json");

  if (!sub) {
    if (jsonHint) {
      return emitError("invalid", "Missing svc subcommand.", 'Run "pol svc --help" for usage.', false, true, io, 2);
    }
    io.stderr(SVC_USAGE);
    return 2;
  }

  if (sub === "--help" || sub === "-h") {
    io.stdout(SVC_USAGE);
    return 0;
  }

  if (rest.includes("--help") || rest.includes("-h")) {
    const subHelp = SVC_SUB_USAGE[sub];
    if (subHelp) {
      io.stdout(subHelp);
      return 0;
    }
    return emitError("invalid", `Unknown svc subcommand "${sub}".`, 'Run "pol svc --help" for usage.', false, jsonHint, io, 2);
  }

  if (sub !== "list" && sub !== "schema" && sub !== "call") {
    return emitError("invalid", `Unknown svc subcommand "${sub}".`, 'Run "pol svc --help" for usage.', false, jsonHint, io, 2);
  }

  try {
    const { values, positionals } = parseArgs({
      args: [...rest],
      allowPositionals: true,
      options: {
        host: { type: "string" },
        city: { type: "string" },
        dir: { type: "string" },
        "key-file": { type: "string" },
        pass: { type: "string" },
        input: { type: "string" },
        "dry-run": { type: "boolean" },
        fields: { type: "string" },
        "max-items": { type: "string" },
        cursor: { type: "string" },
        limit: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });

    const jsonMode = values.json === true;
    if (values.help === true) {
      io.stdout(SVC_SUB_USAGE[sub] ?? SVC_USAGE);
      return 0;
    }

    let savedConfig: ReturnType<typeof readCliConfig>;
    try {
      savedConfig = readCliConfig(resolveConfigDataDir(values.dir));
    } catch (err) {
      if (err instanceof ConfigSecurityError) {
        return emitError("forbidden", err.message, "Remove any symlinks in the CLI data directory and retry.", false, jsonMode, io, 1);
      }
      const isValidation = err instanceof ConfigValidationError;
      return emitError(
        "invalid",
        err instanceof Error ? err.message : String(err),
        isValidation ? 'Run "pol config list" or pass a valid --dir path.' : 'Run "pol svc --help" for usage.',
        false,
        jsonMode,
        io,
        2,
      );
    }

    const rawHost = values.host ?? nonEmptyEnv(process.env.POL_HOST) ?? savedConfig.host;
    if (!rawHost) {
      return emitError("invalid", "--host <url> is required.", `Run "pol svc ${sub} --help" for usage.`, false, jsonMode, io, 2);
    }
    let host: string;
    try {
      host = validateHostUrl(rawHost);
    } catch (err) {
      return emitError(
        "invalid",
        err instanceof Error ? err.message : String(err),
        `Pass a valid http(s) URL to --host.`,
        false,
        jsonMode,
        io,
        2,
      );
    }

    if (values["key-file"] !== undefined && containsControlChar(values["key-file"])) {
      return emitError(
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
      return emitError(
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
        return emitError("forbidden", formatPassError(err), "Provide a valid cap/grant assistant credential.", false, jsonMode, io, 1);
      }
    }

    const effectiveCity = values.city ?? nonEmptyEnv(process.env.POL_CITY) ?? savedConfig.city ?? parsedPass?.city;
    if (effectiveCity !== undefined && containsControlChar(effectiveCity)) {
      return emitError(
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
        const check = await enforcePass(parsedPass, "svc", sub === "schema" ? "describe" : sub);
        if (!check.ok) {
          return emitError(check.error.code, check.error.messageKey, check.error.nextStep ?? "", false, jsonMode, io, 1);
        }
      }
      if (values["key-file"] !== undefined) {
        try {
          identity = loadIdentity(values["key-file"]);
        } catch (err) {
          return emitError(
            "invalid",
            err instanceof Error ? err.message : String(err),
            "Provide a readable JSON key file with did and hex secret.",
            false,
            jsonMode,
            io,
            1,
          );
        }
      } else {
        identity = await loadDefaultKeyringIdentity(values.dir);
        fromKeyring = identity !== undefined;
      }
    }

    const truncateHuman = io === DEFAULT_IO ? Boolean(process.stdout.isTTY) : Boolean(io.isTTY);

    if (sub === "list") {
      if (positionals.length > 0) {
        return emitError(
          "invalid",
          `Unexpected argument "${positionals[0] ?? ""}".`,
          'Run "pol svc list --help" for usage.',
          false,
          jsonMode,
          io,
          2,
        );
      }
      const listed = await runWithOptionalKeyringAuth(identity, fromKeyring, host, (auth) =>
        listServices(host, {
          ...(effectiveCity !== undefined ? { to: effectiveCity } : {}),
          ...(auth !== undefined ? { authorization: auth } : {}),
          ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
        }),
      );
      const allServices = Object.entries(listed.svcs)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, cid]) => {
          const spec = cid.toString();
          const block = listed.blocks[spec];
          const doc = block && typeof block.doc === "string" ? block.doc : undefined;
          const callsObj = block?.calls && typeof block.calls === "object" && !Array.isArray(block.calls) ? block.calls : {};
          const calls = Object.keys(callsObj).sort();
          return {
            name,
            spec,
            ...(doc !== undefined ? { doc } : {}),
            calls,
          };
        });
      const rawLimit = values.limit !== undefined ? Number.parseInt(values.limit, 10) : undefined;
      if (rawLimit !== undefined && (!Number.isSafeInteger(rawLimit) || rawLimit < 1)) {
        return emitError("invalid", "--limit expects a positive integer.", 'Run "pol svc list --help" for usage.', false, jsonMode, io, 2);
      }
      const cursorTrimmed = values.cursor?.trim() ?? "";
      const hasPagination = rawLimit !== undefined || cursorTrimmed !== "";
      const paged = hasPagination ? paginateServices(allServices, rawLimit, cursorTrimmed) : { items: allServices, nextCursor: undefined };
      const services = paged.items;
      if (jsonMode) {
        io.stdout(
          stringifyJson({
            ok: true,
            data: {
              host,
              services,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          }),
        );
        return 0;
      }
      if (services.length === 0) {
        io.stdout("(none)");
        return 0;
      }
      io.stdout(
        formatTable(
          services.map((entry) => ({
            service: entry.name,
            calls: entry.calls.join(", "),
            doc: entry.doc ?? "-",
          })),
          { truncate: truncateHuman },
        ),
      );
      return 0;
    }

    if (sub === "schema") {
      const [service, extra] = positionals;
      if (!service) {
        return emitError("invalid", "Missing <service> argument.", 'Run "pol svc schema --help" for usage.', false, jsonMode, io, 2);
      }
      if (extra !== undefined) {
        return emitError("invalid", `Unexpected argument "${extra}".`, 'Run "pol svc schema --help" for usage.', false, jsonMode, io, 2);
      }
      if (containsControlChar(service) || !isServiceName(service)) {
        return emitError(
          "invalid",
          `Invalid service name "${service}".`,
          'Run "pol svc list --host <url>" to list services.',
          false,
          jsonMode,
          io,
          2,
        );
      }
      const listed = await runWithOptionalKeyringAuth(identity, fromKeyring, host, (auth) =>
        listServices(host, {
          ...(effectiveCity !== undefined ? { to: effectiveCity } : {}),
          ...(auth !== undefined ? { authorization: auth } : {}),
          ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
        }),
      );
      const cid = listed.svcs[service];
      if (!cid) {
        return emitError(
          "not_found",
          `Service "${service}" is not advertised by ${host}.`,
          `Run "pol svc list --host ${host}" to inspect available services.`,
          false,
          jsonMode,
          io,
          1,
        );
      }
      const specCid = cid.toString();
      const rawBlock = listed.blocks[specCid];
      if (!rawBlock || descriptionProblem(rawBlock) !== undefined) {
        return emitError(
          "unavailable",
          `Service "${service}" description block (${specCid}) is missing or invalid.`,
          "Verify the host serves a valid zu-svc description block.",
          false,
          jsonMode,
          io,
          1,
        );
      }
      const desc = rawBlock as Description;
      const doc = typeof desc.doc === "string" ? desc.doc : undefined;
      const calls: Record<
        string,
        {
          readonly doc?: string;
          readonly anon?: boolean;
          readonly args: Record<string, unknown>;
          readonly ret: Record<string, unknown>;
          readonly errs?: Record<string, string>;
        }
      > = {};
      for (const callName of Object.keys(desc.calls).sort()) {
        const callDesc = desc.calls[callName];
        const callDoc = callDesc && typeof callDesc.doc === "string" ? callDesc.doc : undefined;
        const anon = callDesc && typeof callDesc.anon === "boolean" ? callDesc.anon : undefined;
        const errsObj =
          callDesc?.errs && typeof callDesc.errs === "object" && !Array.isArray(callDesc.errs)
            ? Object.fromEntries(
                Object.entries(callDesc.errs as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][],
              )
            : undefined;
        calls[callName] = {
          ...(callDoc !== undefined ? { doc: callDoc } : {}),
          ...(anon !== undefined ? { anon } : {}),
          args: toJsonSchema(argsOf(desc, callName)),
          ret: toJsonSchema(retOf(desc, callName)),
          ...(errsObj && Object.keys(errsObj).length > 0 ? { errs: errsObj } : {}),
        };
      }
      if (jsonMode) {
        io.stdout(
          stringifyJson({
            ok: true,
            data: {
              service,
              spec: specCid,
              ...(doc !== undefined ? { doc } : {}),
              calls,
            },
          }),
        );
        return 0;
      }
      io.stdout(formatSchemaHuman(service, specCid, doc, calls));
      return 0;
    }

    const [service, call, extra] = positionals;
    if (!service || !call) {
      return emitError(
        "invalid",
        "Missing <service> and <call> arguments.",
        'Run "pol svc call --help" for usage.',
        false,
        jsonMode,
        io,
        2,
      );
    }
    if (extra !== undefined) {
      return emitError("invalid", `Unexpected argument "${extra}".`, 'Run "pol svc call --help" for usage.', false, jsonMode, io, 2);
    }
    if (containsControlChar(service) || !isServiceName(service)) {
      return emitError(
        "invalid",
        `Invalid service name "${service}".`,
        'Run "pol svc list --host <url>" to list services.',
        false,
        jsonMode,
        io,
        2,
      );
    }
    if (containsControlChar(call) || !isCallName(call)) {
      return emitError(
        "invalid",
        `Invalid call name "${call}".`,
        `Run "pol svc schema ${service} --host ${host}" to inspect valid calls.`,
        false,
        jsonMode,
        io,
        2,
      );
    }

    let fields: readonly string[] | undefined;
    let maxItems: number | undefined;
    let cursor: number | undefined;
    try {
      if (values.fields !== undefined) fields = parseFieldsFlag(values.fields);
      if (values["max-items"] !== undefined) maxItems = parseMaxItemsFlag(values["max-items"]);
      if (values.cursor !== undefined) cursor = parseCursorFlag(values.cursor);
    } catch (err) {
      return emitError(
        "invalid",
        err instanceof Error ? err.message : String(err),
        'Run "pol svc call --help" for usage.',
        false,
        jsonMode,
        io,
        2,
      );
    }

    let rawInputObj: Record<string, unknown> = {};
    let drislInput: ValueMap = {};
    if (values.input !== undefined) {
      try {
        rawInputObj = readInputObject(values.input, io);
        const converted = fromJson(rawInputObj);
        if (converted === null || typeof converted !== "object" || Array.isArray(converted) || converted instanceof Uint8Array) {
          throw new Error("--input must convert to a Zu map");
        }
        drislInput = converted as ValueMap;
      } catch (err) {
        return emitError(
          "invalid",
          err instanceof Error ? err.message : String(err),
          "Pass a valid JSON object matching Zu types to --input.",
          false,
          jsonMode,
          io,
          2,
        );
      }
    }

    if (values["dry-run"] === true) {
      const dryData = {
        host,
        service,
        call,
        ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
        ...(identity !== undefined ? { as: identity.did } : {}),
        input: rawInputObj,
      };
      if (jsonMode) {
        io.stdout(stringifyJson({ ok: true, dryRun: true, data: dryData }));
      } else {
        io.stdout(formatHumanData({ "dry-run": `${service}.${call}`, ...dryData }, { truncate: truncateHuman }));
      }
      return 0;
    }

    const rawResult = await runWithOptionalKeyringAuth(identity, fromKeyring, host, (auth) =>
      callService(host, service, call, drislInput, {
        ...(effectiveCity !== undefined ? { to: effectiveCity } : {}),
        ...(auth !== undefined ? { authorization: auth } : {}),
        ...(io.fetch !== undefined ? { fetch: io.fetch } : {}),
      }),
    );

    const jsonResult = normalizeForJson(rawResult);
    const shaped =
      fields !== undefined || maxItems !== undefined || cursor !== undefined
        ? shapeOutputData(jsonResult, {
            ...(fields !== undefined ? { fields } : {}),
            ...(maxItems !== undefined ? { maxItems } : {}),
            ...(cursor !== undefined ? { cursor } : {}),
          })
        : { data: jsonResult };

    if (jsonMode) {
      io.stdout(
        stringifyJson({
          ok: true,
          data: shaped.data,
          ...(shaped.meta !== undefined ? { meta: shaped.meta } : {}),
        }),
      );
      return 0;
    }
    const rendered = formatHumanData(shaped.data, { truncate: truncateHuman });
    const note = formatTruncationNote(shaped.meta);
    io.stdout(note ? `${rendered}\n${note}` : rendered);
    return 0;
  } catch (err) {
    if (err instanceof SvcError) {
      const mapped = mapSvcError(err);
      return emitError(
        mapped.code,
        `${err.err} (${err.status}): ${err.message}`,
        "Verify host URL, service/call names, and credentials.",
        mapped.retryable,
        jsonHint,
        io,
        1,
      );
    }
    const errCode = err !== null && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
    const isParseErr = errCode.startsWith("ERR_PARSE_ARGS_");
    return emitError(
      isParseErr ? "invalid" : "unavailable",
      err instanceof Error ? err.message : String(err),
      isParseErr ? `Run "pol svc ${sub} --help" for usage.` : "Check network connectivity and host status.",
      !isParseErr,
      jsonHint,
      io,
      isParseErr ? 2 : 1,
    );
  }
}

export interface SvcCommandDefaults {
  readonly getDataDir?: () => string | undefined;
  readonly getCity?: () => string | undefined;
  readonly getFetch?: () => typeof fetch | undefined;
}

interface ListedServiceItem {
  readonly name: string;
  readonly spec: string;
  readonly doc?: string;
  readonly calls: readonly string[];
}

function paginateServices(
  all: readonly ListedServiceItem[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly items: readonly ListedServiceItem[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let startIndex = 0;
  if (trimmed !== "") {
    const matched = all.findIndex((entry) => entry.name === trimmed);
    if (matched >= 0) {
      startIndex = matched + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      startIndex = m?.[1] !== undefined ? Math.min(all.length, Number.parseInt(m[1], 10)) : all.length;
    }
  }
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? startIndex + cap : undefined;
  const items = all.slice(startIndex, end);
  if (startIndex + items.length < all.length && items.length > 0) {
    const last = items[items.length - 1];
    return {
      items,
      ...(last ? { nextCursor: last.name } : {}),
    };
  }
  return { items };
}

function isPlainJsonMap(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array);
}

const jsonMapSchema: Schema<Readonly<Record<string, unknown>>> = {
  is: isPlainJsonMap,
  field: { type: "map" },
};

function mapSvcActionCode(err: SvcError): { readonly code: ActionErrorCode; readonly retryable: boolean } {
  if (err.status === 401 || err.status === 403 || err.err === "deny") return { code: "forbidden", retryable: false };
  if (err.status === 404 || err.err === "none") return { code: "not_found", retryable: false };
  if (err.status === 400 || err.err === "bad") return { code: "invalid", retryable: false };
  if (err.status === 429 || err.status >= 500 || err.err === "busy" || err.err === "full") return { code: "unavailable", retryable: true };
  return { code: "unavailable", retryable: false };
}

function catchSvcCallError(err: unknown): ActionOutcome<never> {
  if (err instanceof SvcError) {
    const mapped = mapSvcActionCode(err);
    return {
      ok: false,
      error: {
        code: mapped.code,
        retryable: mapped.retryable,
        messageKey: `${err.err} (${err.status}): ${err.message}`,
        nextStep: "Verify host URL, service/call names, and credentials.",
      },
    };
  }
  return {
    ok: false,
    error: {
      code: "unavailable",
      retryable: true,
      messageKey: err instanceof Error ? err.message : String(err),
      nextStep: "Check host network connectivity and status.",
    },
  };
}

function envPassOf(env: CommandRunContext | undefined): ScopedPass | undefined {
  if (!env || typeof env !== "object") return undefined;
  return (env as { readonly pass?: ScopedPass }).pass;
}

async function resolveSvcConnection(
  args: {
    readonly host?: string | undefined;
    readonly city?: string | undefined;
    readonly keyFile?: string | undefined;
    readonly pass?: string | undefined;
    readonly dir?: string | undefined;
  },
  defaults: SvcCommandDefaults,
  env?: CommandRunContext,
): Promise<
  | {
      readonly ok: true;
      readonly host: string;
      readonly city?: string;
      readonly identity?: KeyringIdentity;
      readonly fromKeyring: boolean;
      readonly fetch?: typeof fetch;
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

  const rawHost = args.host?.trim() || nonEmptyEnv(process.env.POL_HOST) || savedConfig.host;
  if (!rawHost) {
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
  let host: string;
  try {
    host = validateHostUrl(rawHost);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "host",
        retryable: false,
        messageKey: err instanceof Error ? err.message : String(err),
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
            nextStep: "Provide a readable JSON key file with did and hex secret.",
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
    ...(effectiveCity !== undefined ? { city: effectiveCity } : {}),
    ...(identity !== undefined ? { identity } : {}),
    fromKeyring,
    ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}),
  };
}

export function createSvcCommands(defaults: SvcCommandDefaults = {}): CommandMap {
  const connFields = {
    host: s.optional(s.doc(s.string(2048), "Target Pol host http(s) URL (falls back to POL_HOST or saved config.host)")),
    city: s.optional(s.doc(s.string(256), "Optional target city DID")),
    keyFile: s.optional(s.doc(s.string(4096), "Optional JSON key file with did and hex secret")),
    pass: s.optional(s.doc(s.string(16384), "Optional cap/grant assistant credential token or file")),
    dir: s.optional(s.doc(s.string(4096), "Optional local CLI data directory")),
  };

  return defineCommands({
    list: {
      doc: "List zu-svc services advertised by a Pol host with cursor pagination.",
      effect: "read",
      args: s.object({
        ...connFields,
        limit: s.optional(s.doc(s.int(), "Maximum number of services to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        host: s.string(2048),
        services: s.array(
          s.object({
            name: s.string(128),
            spec: s.string(256),
            doc: s.optional(s.string(4096)),
            calls: s.array(s.string(128), 256),
          }),
          1000,
        ),
        nextCursor: s.optional(s.string(256)),
      }),
      errs: {
        invalid: "Host URL or pagination parameters are invalid.",
        forbidden: "Host rejected caller credentials.",
        unavailable: "Host zu-svc endpoint is unreachable.",
      },
      async run(args, env?: CommandRunContext) {
        const conn = await resolveSvcConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const listed = await runWithOptionalKeyringAuth(conn.identity, conn.fromKeyring, conn.host, (auth) =>
            listServices(conn.host, {
              ...(conn.city !== undefined ? { to: conn.city } : {}),
              ...(auth !== undefined ? { authorization: auth } : {}),
              ...(conn.fetch !== undefined ? { fetch: conn.fetch } : {}),
            }),
          );
          const allServices: ListedServiceItem[] = Object.entries(listed.svcs)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, cid]) => {
              const spec = cid.toString();
              const block = listed.blocks[spec];
              const doc = block && typeof block.doc === "string" ? block.doc : undefined;
              const callsObj = block?.calls && typeof block.calls === "object" && !Array.isArray(block.calls) ? block.calls : {};
              const calls = Object.keys(callsObj).sort();
              return {
                name,
                spec,
                ...(doc !== undefined ? { doc } : {}),
                calls,
              };
            });
          const hasPagination = args.limit !== undefined || (args.cursor !== undefined && args.cursor.trim() !== "");
          const paged = hasPagination ? paginateServices(allServices, args.limit, args.cursor) : { items: allServices };
          return {
            ok: true,
            data: {
              host: conn.host,
              services: paged.items,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        } catch (err) {
          return catchSvcCallError(err);
        }
      },
    },
    describe: {
      doc: "Inspect a host zu-svc service description and return JSON Schemas for its calls.",
      effect: "read",
      args: s.object({
        ...connFields,
        service: s.doc(s.text(128), "Target zu-svc service name"),
      }),
      ret: s.object({
        service: s.string(128),
        spec: s.string(256),
        doc: s.optional(s.string(4096)),
        calls: s.record(
          s.object({
            doc: s.optional(s.string(4096)),
            anon: s.optional(s.boolean()),
            args: jsonMapSchema,
            ret: jsonMapSchema,
            errs: s.optional(s.record(s.string(4096))),
          }),
        ),
      }),
      errs: {
        invalid: "Host URL or service name is invalid.",
        forbidden: "Host rejected caller credentials.",
        not_found: "Service is not advertised by the host.",
        unavailable: "Host service description block is missing or invalid.",
      },
      async run(args, env?: CommandRunContext) {
        const serviceName = args.service.trim();
        if (containsControlChar(serviceName) || !isServiceName(serviceName)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "service",
              retryable: false,
              messageKey: `Invalid service name "${serviceName}".`,
              nextStep: "Call svc.list to inspect valid service names.",
            },
          };
        }
        const conn = await resolveSvcConnection(args, defaults, env);
        if (!conn.ok) return conn;
        try {
          const listed = await runWithOptionalKeyringAuth(conn.identity, conn.fromKeyring, conn.host, (auth) =>
            listServices(conn.host, {
              ...(conn.city !== undefined ? { to: conn.city } : {}),
              ...(auth !== undefined ? { authorization: auth } : {}),
              ...(conn.fetch !== undefined ? { fetch: conn.fetch } : {}),
            }),
          );
          const cid = listed.svcs[serviceName];
          if (!cid) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "service",
                retryable: false,
                messageKey: `Service "${serviceName}" is not advertised by ${conn.host}.`,
                nextStep: `Call svc.list against ${conn.host} to see available services.`,
              },
            };
          }
          const specCid = cid.toString();
          const rawBlock = listed.blocks[specCid];
          if (!rawBlock || descriptionProblem(rawBlock) !== undefined) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: `Service "${serviceName}" description block (${specCid}) is missing or invalid.`,
                nextStep: "Verify the host serves a valid zu-svc description block.",
              },
            };
          }
          const desc = rawBlock as Description;
          const doc = typeof desc.doc === "string" ? desc.doc : undefined;
          const calls: Record<
            string,
            {
              readonly doc?: string;
              readonly anon?: boolean;
              readonly args: Readonly<Record<string, unknown>>;
              readonly ret: Readonly<Record<string, unknown>>;
              readonly errs?: Readonly<Record<string, string>>;
            }
          > = {};
          for (const callName of Object.keys(desc.calls).sort()) {
            const callDesc = desc.calls[callName];
            const callDoc = callDesc && typeof callDesc.doc === "string" ? callDesc.doc : undefined;
            const anon = callDesc && typeof callDesc.anon === "boolean" ? callDesc.anon : undefined;
            const errsObj =
              callDesc?.errs && typeof callDesc.errs === "object" && !Array.isArray(callDesc.errs)
                ? Object.fromEntries(
                    Object.entries(callDesc.errs as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][],
                  )
                : undefined;
            calls[callName] = {
              ...(callDoc !== undefined ? { doc: callDoc } : {}),
              ...(anon !== undefined ? { anon } : {}),
              args: toJsonSchema(argsOf(desc, callName)),
              ret: toJsonSchema(retOf(desc, callName)),
              ...(errsObj && Object.keys(errsObj).length > 0 ? { errs: errsObj } : {}),
            };
          }
          return {
            ok: true,
            data: {
              service: serviceName,
              spec: specCid,
              ...(doc !== undefined ? { doc } : {}),
              calls,
            },
          };
        } catch (err) {
          return catchSvcCallError(err);
        }
      },
    },
    call: {
      doc: "Invoke a host zu-svc service call with structured JSON arguments.",
      effect: "write",
      args: s.object({
        ...connFields,
        service: s.doc(s.text(128), "Target zu-svc service name"),
        call: s.doc(s.text(128), "Target service call name"),
        input: s.optional(s.doc(jsonMapSchema, "Optional JSON input object for the service call")),
      }),
      ret: jsonMapSchema,
      errs: {
        invalid: "Host URL, service/call name, or input payload is invalid.",
        forbidden: "Host rejected credentials or caller lacks permission.",
        not_found: "Service or call was not found on the host.",
        unavailable: "Host service call failed or timed out.",
      },
      async run(args, env?: CommandRunContext) {
        const serviceName = args.service.trim();
        const callName = args.call.trim();
        if (containsControlChar(serviceName) || !isServiceName(serviceName)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "service",
              retryable: false,
              messageKey: `Invalid service name "${serviceName}".`,
              nextStep: "Call svc.list to inspect valid service names.",
            },
          };
        }
        if (containsControlChar(callName) || !isCallName(callName)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "call",
              retryable: false,
              messageKey: `Invalid call name "${callName}".`,
              nextStep: `Call svc.describe for "${serviceName}" to inspect valid calls.`,
            },
          };
        }
        const conn = await resolveSvcConnection(args, defaults, env);
        if (!conn.ok) return conn;
        let drislInput: ValueMap = {};
        if (args.input !== undefined) {
          try {
            const converted = fromJson(args.input);
            if (converted === null || typeof converted !== "object" || Array.isArray(converted) || converted instanceof Uint8Array) {
              throw new Error("input must convert to a Zu map");
            }
            drislInput = converted as ValueMap;
          } catch (err) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "input",
                retryable: false,
                messageKey: err instanceof Error ? err.message : String(err),
                nextStep: "Pass a plain JSON object matching Zu types for input.",
              },
            };
          }
        }
        try {
          const rawResult = await runWithOptionalKeyringAuth(conn.identity, conn.fromKeyring, conn.host, (auth) =>
            callService(conn.host, serviceName, callName, drislInput, {
              ...(conn.city !== undefined ? { to: conn.city } : {}),
              ...(auth !== undefined ? { authorization: auth } : {}),
              ...(conn.fetch !== undefined ? { fetch: conn.fetch } : {}),
            }),
          );
          const normalized = normalizeForJson(rawResult);
          return {
            ok: true,
            data: isPlainJsonMap(normalized) ? normalized : { result: normalized },
          };
        } catch (err) {
          return catchSvcCallError(err);
        }
      },
    },
  });
}
