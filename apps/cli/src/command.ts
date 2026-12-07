import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ActionOutcome, CommandSpec, Prompt } from "@pol/contract/outcome";
import { commandDescriptorOf, commandToolsJsonSchema } from "@pol/contract/outcome";
import { bodyCid, Cid, type Value, type ValueMap, valueProblem } from "@pol/zu";
import { CliUsageError, extractGlobalFlags, parseCommandFlags } from "./args.ts";
import type { ScopedPass } from "./pass.ts";
import { type CreatedApproval, consumeApprovalToken, createApprovalToken } from "./resume.ts";
import { defaultDataDir, missingAppOutcome, missingCommandOutcome, startCommandRuntime } from "./runtime.ts";
import { loadAllAppSchemas, loadAppSchema } from "./schema.ts";

export interface CliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  readonly readStdin?: () => string;
  readonly isTTY?: boolean;
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  readStdin: () => readFileSync(0, "utf8"),
  isTTY: Boolean(process.stdin.isTTY && process.stderr.isTTY),
};

function defaultReadInput(raw: string, io: CliIo): Record<string, unknown> {
  const text = raw === "-" ? (io.readStdin ? io.readStdin() : readFileSync(0, "utf8")) : raw;
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliUsageError("--input must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function toDrislMap(obj: Record<string, unknown>): ValueMap {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = toDrislCandidate(v);
  }
  return out;
}

function toDrislCandidate(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    Cid.isCid(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(toDrislCandidate);
  if (typeof value === "object") {
    const out: Record<string, Value> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toDrislCandidate(v);
    }
    return out;
  }
  return null;
}

function emitOutcome(
  outcome: ActionOutcome<unknown>,
  jsonMode: boolean,
  io: CliIo,
  extra?: { readonly dryRun?: boolean; readonly approval?: CreatedApproval },
): number {
  const payload = extra
    ? {
        ...outcome,
        ...(extra.dryRun ? { dryRun: true } : {}),
        ...(extra.approval ? { approval: extra.approval } : {}),
      }
    : outcome;
  if (jsonMode) {
    io.stdout(JSON.stringify(payload));
    return outcome.ok ? 0 : 1;
  }
  if (outcome.ok) {
    if (extra?.dryRun) {
      io.stdout(`dry-run ok: ${JSON.stringify(outcome.data)}`);
    } else {
      io.stdout(JSON.stringify(outcome.data, null, 2));
    }
    return 0;
  }
  io.stderr(`error (${outcome.error.code}): ${outcome.error.messageKey}`);
  if (outcome.error.nextStep) io.stderr(`next: ${outcome.error.nextStep}`);
  if (extra?.approval) io.stderr(`resume: pol resume ${extra.approval.token}`);
  return 1;
}

function buildConfirmPrompt(spec: CommandSpec, args: Record<string, unknown>): Prompt | undefined {
  if (typeof spec.confirm === "function") return spec.confirm(args);
  return undefined;
}

export function runSchemaCli(argv: readonly string[], io: CliIo = DEFAULT_IO): number {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    io.stderr(`pol: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const appName = flags.rest[0];
  if (!appName) {
    const apps = loadAllAppSchemas();
    io.stdout(
      JSON.stringify({
        apps: apps.map((entry) => ({
          app: entry.app,
          title: entry.title,
          summary: entry.summary,
          commands: entry.commands,
          tools: entry.tools,
        })),
      }),
    );
    return 0;
  }
  const entry = loadAppSchema(appName);
  if (!entry) {
    return emitOutcome(missingAppOutcome(appName), true, io);
  }
  io.stdout(
    JSON.stringify({
      app: entry.app,
      title: entry.title,
      summary: entry.summary,
      commands: entry.commands,
      tools: entry.tools,
    }),
  );
  return 0;
}

export async function runResumeCli(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    io.stderr(`pol resume: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const token = flags.rest[0];
  if (!token) {
    const errOutcome: ActionOutcome<never> = {
      ok: false,
      error: {
        code: "invalid",
        retryable: false,
        messageKey: "Usage: pol resume <token> [--dir <path>] [--json]",
        nextStep: "Pass the approval token returned by a needs_approval command.",
      },
    };
    if (flags.json) io.stdout(JSON.stringify(errOutcome));
    else io.stderr(errOutcome.error.messageKey);
    return 2;
  }

  const dataDir = resolve(flags.dir && flags.dir.trim() !== "" ? flags.dir.trim() : defaultDataDir());
  const consumed = consumeApprovalToken(dataDir, token);
  if (!consumed.ok) {
    return emitOutcome(consumed, flags.json, io);
  }
  const pending = consumed.data;

  let pass: ScopedPass | undefined;
  if (flags.pass !== undefined) {
    const { enforcePass, formatPassError, parsePass } = await import("./pass.ts");
    try {
      pass = parsePass(flags.pass);
    } catch (err) {
      return emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: formatPassError(err),
            nextStep: "Provide a valid cap/grant pass token or file.",
          },
        },
        flags.json,
        io,
      );
    }
    if (pending.passDigest === undefined || pass.rawDigest === pending.passDigest) {
      const staticDescriptor = loadAppSchema(pending.app)?.commands[pending.command];
      const precheck = await enforcePass(pass, pending.app, pending.command, staticDescriptor?.effect);
      if (!precheck.ok) return emitOutcome(precheck, flags.json, io);
    }
  }
  if (pending.passDigest !== undefined && (!pass || pass.rawDigest !== pending.passDigest)) {
    return emitOutcome(
      {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: "Approval token requires the matching --pass credential.",
          nextStep: "Pass the same --pass credential used when creating this approval token.",
        },
      },
      flags.json,
      io,
    );
  }

  const runtime = await startCommandRuntime({
    profile: "cli",
    dir: dataDir,
    ...(pending.city !== undefined ? { city: pending.city } : flags.city !== undefined ? { city: flags.city } : {}),
    local: pending.local || flags.local,
    target: pending.app,
    confirmPolicy: "approve",
  });
  let didWrite = false;
  try {
    const cmds = await runtime.commandsOf(pending.app);
    if (!cmds) return emitOutcome(missingAppOutcome(pending.app), flags.json, io);
    const spec = cmds[pending.command];
    if (!spec) return emitOutcome(missingCommandOutcome(pending.app, pending.command), flags.json, io);
    if (pass) {
      const { enforcePass } = await import("./pass.ts");
      const checked = await enforcePass(pass, pending.app, pending.command, spec.effect, { store: runtime.app.ctx.get("store") });
      if (!checked.ok) return emitOutcome(checked, flags.json, io);
    }
    didWrite = spec.effect === "write";
    const outcome = await spec.run({ ...pending.args });
    return emitOutcome(outcome, flags.json, io);
  } finally {
    await runtime.dispose({ flush: didWrite });
  }
}

export async function runCommandCli(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> {
  let flags: ReturnType<typeof extractGlobalFlags>;
  try {
    flags = extractGlobalFlags(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`pol: ${msg}`);
    return 2;
  }

  if (flags.schema) {
    return runSchemaCli(argv, io);
  }

  const [appName, cmdName, ...cmdTokens] = flags.rest;
  if (!appName || !cmdName) {
    const msg =
      "usage: pol <app> <cmd> [--flags] [--input -] [--json] [--dry-run] [--local] [--dir <path>] [--city <url>] [--pass <token-or-file>]";
    if (flags.json) {
      io.stdout(
        JSON.stringify({
          ok: false,
          error: {
            code: "invalid",
            retryable: false,
            messageKey: msg,
            nextStep: 'Run "pol --schema" to inspect available apps and commands.',
          },
        }),
      );
    } else {
      io.stderr(msg);
    }
    return 2;
  }

  let pass: ScopedPass | undefined;
  if (flags.pass !== undefined) {
    const { formatPassError, parsePass } = await import("./pass.ts");
    try {
      pass = parsePass(flags.pass);
    } catch (err) {
      return emitOutcome(
        {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: formatPassError(err),
            nextStep: "Pass a valid cap/grant JSON token, base64url pass, or regular file path.",
          },
        },
        flags.json,
        io,
      );
    }
  }

  let baseInput: Record<string, unknown> | undefined;
  if (flags.input !== undefined) {
    try {
      baseInput = defaultReadInput(flags.input, io);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (flags.json) {
        io.stdout(
          JSON.stringify({
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: msg,
              nextStep: "Pass a valid JSON object to --input.",
            },
          }),
        );
      } else {
        io.stderr(`pol: ${msg}`);
      }
      return 2;
    }
  }

  if (flags.dryRun) {
    const schemaEntry = loadAppSchema(appName);
    if (!schemaEntry) return emitOutcome(missingAppOutcome(appName), flags.json, io);
    const descriptor = schemaEntry.commands[cmdName];
    if (!descriptor) return emitOutcome(missingCommandOutcome(appName, cmdName), flags.json, io);

    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = parseCommandFlags(cmdTokens, descriptor.args, baseInput);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (flags.json) {
        io.stdout(
          JSON.stringify({
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: msg,
              nextStep: `Run "pol ${appName} --schema" to inspect valid flags for ${appName}.${cmdName}.`,
            },
          }),
        );
      } else {
        io.stderr(`pol: ${msg}`);
      }
      return 2;
    }

    const vp = valueProblem(descriptor.args, toDrislCandidate(parsedArgs), "input");
    if (vp !== undefined) {
      return emitOutcome(
        {
          ok: false,
          error: {
            code: "invalid",
            retryable: false,
            messageKey: `Invalid arguments: ${vp}`,
            nextStep: `Run "pol ${appName} --schema" and provide all required fields.`,
          },
        },
        flags.json,
        io,
      );
    }

    if (pass) {
      const { enforcePass } = await import("./pass.ts");
      const checked = await enforcePass(pass, appName, cmdName, descriptor.effect);
      if (!checked.ok) return emitOutcome(checked, flags.json, io);
    }

    const tool = commandToolsJsonSchema(appName, { [cmdName]: descriptor })[0];
    return emitOutcome(
      {
        ok: true,
        data: {
          app: appName,
          command: cmdName,
          effect: descriptor.effect,
          confirm: Boolean(descriptor.confirm),
          args: parsedArgs,
          schema: tool,
        },
      },
      flags.json,
      io,
      { dryRun: true },
    );
  }

  if (pass) {
    const { enforcePass } = await import("./pass.ts");
    const staticDescriptor = loadAppSchema(appName)?.commands[cmdName];
    const precheck = await enforcePass(pass, appName, cmdName, staticDescriptor?.effect);
    if (!precheck.ok) return emitOutcome(precheck, flags.json, io);
  }

  const runtime = await startCommandRuntime({
    profile: "cli",
    ...(flags.dir !== undefined ? { dir: flags.dir } : {}),
    ...(flags.city !== undefined ? { city: flags.city } : {}),
    local: flags.local,
    target: appName,
    confirmPolicy: flags.yes ? "approve" : flags.json || io.isTTY !== true ? "deny" : "prompt",
  });

  let didWrite = false;
  try {
    const cmds = await runtime.commandsOf(appName);
    if (!cmds) return emitOutcome(missingAppOutcome(appName), flags.json, io);
    const spec = cmds[cmdName];
    if (!spec) return emitOutcome(missingCommandOutcome(appName, cmdName), flags.json, io);

    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = parseCommandFlags(cmdTokens, spec.args, baseInput);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (flags.json) {
        io.stdout(
          JSON.stringify({
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: msg,
              nextStep: `Run "pol ${appName} --schema" to inspect valid flags for ${appName}.${cmdName}.`,
            },
          }),
        );
      } else {
        io.stderr(`pol: ${msg}`);
      }
      return 2;
    }

    if (pass) {
      const { enforcePass } = await import("./pass.ts");
      const checked = await enforcePass(pass, appName, cmdName, spec.effect, { store: runtime.app.ctx.get("store") });
      if (!checked.ok) return emitOutcome(checked, flags.json, io);
    }

    const descriptor = commandDescriptorOf(spec);
    if (descriptor.confirm && !flags.yes) {
      const nonInteractive = flags.json || io.isTTY !== true;
      const prompt = buildConfirmPrompt(spec, parsedArgs);
      if (nonInteractive) {
        const approval = createApprovalToken(runtime.dataDir, {
          app: appName,
          command: cmdName,
          args: parsedArgs,
          ...(flags.city !== undefined ? { city: flags.city } : runtime.cityDid !== "" ? { city: runtime.cityDid } : {}),
          local: runtime.local,
          ...(pass ? { passDigest: pass.rawDigest } : {}),
          ...(prompt ? { prompt } : {}),
        });
        return emitOutcome(
          {
            ok: false,
            error: {
              code: "needs_approval",
              retryable: false,
              messageKey: "This action needs confirmation.",
              nextStep: `Run "pol resume ${approval.token}" to approve and execute ${appName}.${cmdName}.`,
            },
          },
          flags.json,
          io,
          { approval },
        );
      }
      const confirm = runtime.app.ctx.get("confirm");
      const allowed = confirm
        ? await confirm.confirm({
            plugin: appName,
            record: {
              by: runtime.app.ctx.get("city")?.now().me ?? "",
              at: Date.now(),
              type: `${appName}.${cmdName}`,
              key: cmdName,
              body: bodyCid(toDrislMap(parsedArgs)),
            },
            ...(prompt ? { prompt } : {}),
          })
        : false;
      if (!allowed) {
        return emitOutcome(
          {
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey: "Action cancelled by user.",
              nextStep: `Re-run ${appName}.${cmdName} and confirm to proceed.`,
            },
          },
          flags.json,
          io,
        );
      }
    }

    let capturedApproval: CreatedApproval | undefined;
    const confirm = runtime.app.ctx.get("confirm");
    const restoreConfirm =
      confirm && (flags.json || io.isTTY !== true) && !flags.yes
        ? confirm.setHandler((req) => {
            capturedApproval = createApprovalToken(runtime.dataDir, {
              app: appName,
              command: cmdName,
              args: parsedArgs,
              ...(flags.city !== undefined ? { city: flags.city } : runtime.cityDid !== "" ? { city: runtime.cityDid } : {}),
              local: runtime.local,
              ...(pass ? { passDigest: pass.rawDigest } : {}),
              ...(req.prompt ? { prompt: req.prompt } : {}),
            });
            return false;
          })
        : undefined;

    try {
      didWrite = spec.effect === "write";
      const outcome = await spec.run(parsedArgs);
      if (!outcome.ok && capturedApproval) {
        didWrite = false;
        return emitOutcome(
          {
            ok: false,
            error: {
              code: "needs_approval",
              retryable: false,
              messageKey: "This action needs confirmation.",
              nextStep: `Run "pol resume ${capturedApproval.token}" to approve and execute ${appName}.${cmdName}.`,
            },
          },
          flags.json,
          io,
          { approval: capturedApproval },
        );
      }
      return emitOutcome(outcome, flags.json, io);
    } finally {
      restoreConfirm?.();
    }
  } finally {
    await runtime.dispose({ flush: didWrite });
  }
}
