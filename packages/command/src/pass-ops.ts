import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  type ActionOutcome,
  actionErrorOf,
  type CommandEffect,
  type CommandMap,
  type CommandRunContext,
  defineCommands,
  s,
} from "@pol/app-kit";
import type { AppStore } from "@pol/contract/app";
import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import {
  base64urlEncode,
  CAP_GRANT_TYPE,
  isKey,
  multikeyToDidKey,
  parsePassGrant,
  randomKey,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { deriveSocketPath, ensurePrivateDir, readDaemonMeta, writePrivateFile } from "./daemon-client.ts";
import { stringifyJson } from "./json-codec.ts";
import { ASSISTANT_CREDENTIAL_TYPE, DAEMON_BROKER_TYPE, formatPassError, parsePass, type ScopedPass } from "./pass.ts";
import { containsControlChar } from "./shaping.ts";

export const DAEMON_BROKERS_FILE = "daemon-brokers.json";

export interface StoredDaemonBrokerGrant {
  readonly id: string;
  readonly tokenSha256: string;
  readonly allow: readonly string[];
  readonly effects?: readonly CommandEffect[];
  readonly end?: number;
  readonly createdAt: number;
}

export interface PassStoreLike extends Pick<AppStore, "query" | "write" | "remove"> {
  readonly localQuery?: (q: RecordQuery) => Promise<HeldRecord[]>;
}

export interface PassConfirmBridge {
  setHandler(fn: (req: { readonly plugin: string; readonly record: { readonly type: string } }) => boolean): () => void;
}

export interface PassCommandDeps {
  readonly getStore?: () => PassStoreLike | undefined;
  readonly getDataDir?: () => string | undefined;
  readonly getCity?: () => string | undefined;
  readonly getOwnerDid?: () => string | undefined;
  readonly getConfirm?: () => PassConfirmBridge | undefined;
  readonly isMcpSession?: () => boolean;
  readonly now?: () => number;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function constantTimeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export function readDaemonBrokerGrants(dataDir: string): readonly StoredDaemonBrokerGrant[] {
  const resolvedDir = resolve(dataDir);
  const dirStat = lstatSync(resolvedDir, { throwIfNoEntry: false });
  if (!dirStat) return [];
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error("refusing to read broker grants from symlink or non-directory");
  }
  const filePath = join(resolvedDir, DAEMON_BROKERS_FILE);
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (!st) return [];
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("refusing to read symlink or non-regular daemon-brokers.json");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    throw new Error("daemon-brokers.json contains malformed JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("daemon-brokers.json must be a JSON object");
  }
  const rawBrokers = (parsed as { brokers?: unknown }).brokers;
  if (!Array.isArray(rawBrokers)) return [];
  const out: StoredDaemonBrokerGrant[] = [];
  for (const item of rawBrokers) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || rec.id.trim() === "") continue;
    if (typeof rec.tokenSha256 !== "string" || !/^[0-9a-f]{64}$/.test(rec.tokenSha256)) continue;
    if (!Array.isArray(rec.allow) || rec.allow.length === 0 || !rec.allow.every((entry) => typeof entry === "string")) continue;
    const effects =
      Array.isArray(rec.effects) && rec.effects.length > 0 && rec.effects.every((e) => e === "read" || e === "write")
        ? (rec.effects as CommandEffect[])
        : undefined;
    const end = typeof rec.end === "number" && Number.isSafeInteger(rec.end) && rec.end > 0 ? rec.end : undefined;
    const createdAt = typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : 0;
    out.push({
      id: rec.id,
      tokenSha256: rec.tokenSha256,
      allow: rec.allow,
      ...(effects !== undefined ? { effects } : {}),
      ...(end !== undefined ? { end } : {}),
      createdAt,
    });
  }
  return out;
}

export function writeDaemonBrokerGrants(dataDir: string, grants: readonly StoredDaemonBrokerGrant[]): void {
  const resolvedDir = resolve(dataDir);
  ensurePrivateDir(resolvedDir);
  const filePath = join(resolvedDir, DAEMON_BROKERS_FILE);
  writePrivateFile(filePath, stringifyJson({ v: 1, brokers: grants }));
}

export function verifyDaemonBrokerToken(dataDir: string, rawToken: string, now: number = Date.now()): ActionOutcome<ScopedPass> {
  const clean = rawToken.trim();
  if (clean === "" || containsControlChar(clean)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or revoked daemon broker token.",
        nextStep: 'Request a fresh broker credential with "pol pass grant --mode broker".',
      },
    };
  }
  let grants: readonly StoredDaemonBrokerGrant[];
  try {
    grants = readDaemonBrokerGrants(dataDir);
  } catch {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Daemon broker registry could not be verified.",
        nextStep: "Verify daemon data directory permissions and retry.",
      },
    };
  }
  const candidateHash = sha256Hex(clean);
  const matched = grants.find((entry) => constantTimeHexEquals(entry.tokenSha256, candidateHash));
  if (!matched) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Invalid or revoked daemon broker token.",
        nextStep: 'Request a fresh broker credential with "pol pass grant --mode broker".',
      },
    };
  }
  if (matched.end !== undefined && now >= matched.end) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "This daemon broker token has expired.",
        nextStep: 'Request a fresh broker credential with "pol pass grant --mode broker".',
      },
    };
  }
  return {
    ok: true,
    data: {
      rawDigest: matched.tokenSha256.slice(0, 32),
      key: matched.id,
      allow: matched.allow,
      ...(matched.effects !== undefined ? { effects: matched.effects } : {}),
      ...(matched.end !== undefined ? { until: matched.end } : {}),
      brokerToken: "[redacted]",
      signed: false,
    },
  };
}

function normalizeCanItems(raw: readonly string[] | string, serviceMode: boolean): string[] | ActionOutcome<never> {
  const flat: string[] = [];
  const pieces = typeof raw === "string" ? [raw] : raw;
  for (const entry of pieces) {
    if (typeof entry !== "string") continue;
    for (const part of entry.split(",")) {
      const trimmed = part.trim();
      if (trimmed === "") continue;
      if (containsControlChar(trimmed)) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "can",
            retryable: false,
            messageKey: "Capability scope entries cannot contain control characters.",
            nextStep: 'Provide valid "<service>/<call>" or "<app>.<command>" scope strings.',
          },
        };
      }
      const normalized =
        serviceMode && !trimmed.includes("/") && trimmed.indexOf(".") > 0 && trimmed.indexOf(".") === trimmed.lastIndexOf(".")
          ? trimmed.replace(".", "/")
          : trimmed;
      if (!flat.includes(normalized)) flat.push(normalized);
    }
  }
  if (flat.length === 0) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "can",
        retryable: false,
        messageKey: "At least one capability scope entry is required in can.",
        nextStep: 'Pass one or more entries such as "stt/start" or "notes.list" to --can.',
      },
    };
  }
  return flat;
}

function validateOutFile(
  rawOut: string,
): { readonly ok: true; readonly path: string } | Extract<ActionOutcome<never>, { readonly ok: false }> {
  const trimmed = rawOut.trim();
  if (trimmed === "" || containsControlChar(trimmed)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "out",
        retryable: false,
        messageKey: "Output credential path is invalid.",
        nextStep: "Pass a valid non-empty file path for out.",
      },
    };
  }
  const outPath = resolve(trimmed);
  const existing = lstatSync(outPath, { throwIfNoEntry: false });
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        field: "out",
        retryable: false,
        messageKey: "Refusing to write credential to a symlink or non-regular file.",
        nextStep: "Choose a regular file path in a private directory.",
      },
    };
  }
  const parent = dirname(outPath);
  const parentSt = lstatSync(parent, { throwIfNoEntry: false });
  if (parentSt?.isSymbolicLink()) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        field: "out",
        retryable: false,
        messageKey: "Refusing to write credential inside a symlinked parent directory.",
        nextStep: "Choose a regular directory path for out.",
      },
    };
  }
  if (!parentSt) {
    mkdirSync(parent, { recursive: true, mode: 0o700 });
  }
  return { ok: true, path: outPath };
}

interface ListedPassItem {
  readonly kind: "cap/grant" | "broker";
  readonly key: string;
  readonly can: readonly string[];
  readonly who?: string;
  readonly giver?: string;
  readonly city?: string;
  readonly cap?: string;
  readonly end?: number;
}

function paginatePassItems(
  items: readonly ListedPassItem[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly items: readonly ListedPassItem[]; readonly nextCursor?: string } {
  const cursorTrimmed = cursor?.trim() ?? "";
  let start = 0;
  if (cursorTrimmed !== "") {
    const idx = items.findIndex((entry) => `${entry.kind}:${entry.key}` === cursorTrimmed || entry.key === cursorTrimmed);
    start = idx >= 0 ? idx + 1 : items.length;
  }
  const sliced = limit !== undefined ? items.slice(start, start + limit) : items.slice(start);
  const last = sliced[sliced.length - 1];
  const hasMore = limit !== undefined && start + sliced.length < items.length && last !== undefined;
  return {
    items: sliced,
    ...(hasMore && last ? { nextCursor: `${last.kind}:${last.key}` } : {}),
  };
}

const passListItemSchema = s.object({
  kind: s.oneOf("cap/grant", "broker"),
  key: s.string(512),
  can: s.array(s.string(256)),
  who: s.optional(s.string(256)),
  giver: s.optional(s.string(256)),
  city: s.optional(s.string(256)),
  cap: s.optional(s.string(256)),
  end: s.optional(s.int()),
});

export function createPassCommands(deps: PassCommandDeps = {}): CommandMap {
  const nowOf = (): number => deps.now?.() ?? Date.now();

  return defineCommands({
    grant: {
      doc: "Issue a standalone did:key cap/grant service credential or a keyless local daemon broker token.",
      effect: "write",
      args: s.object({
        can: s.doc(s.array(s.string(256), 128), 'Allowed calls ("<service>/<call>", "<service>/*", or "<app>.<command>")'),
        mode: s.optional(s.doc(s.oneOf("service", "broker"), 'Credential mode ("service" default or "broker")')),
        ttlSeconds: s.optional(s.doc(s.int(), "Optional time-to-live in seconds from now")),
        end: s.optional(s.doc(s.int(), "Optional expiry timestamp in epoch milliseconds")),
        key: s.optional(s.doc(s.string(512), "Optional record key or broker grant ID")),
        out: s.optional(s.doc(s.string(4096), "Optional 0600 private file path for the generated credential")),
        effects: s.optional(s.doc(s.array(s.oneOf("read", "write"), 2), "Optional effect restriction for broker mode")),
      }),
      ret: s.object({
        mode: s.oneOf("service", "broker"),
        key: s.string(512),
        can: s.array(s.string(256)),
        cap: s.optional(s.string(256)),
        who: s.optional(s.string(256)),
        city: s.optional(s.string(256)),
        socket: s.optional(s.string(4096)),
        end: s.optional(s.int()),
        file: s.optional(s.string(4096)),
        credential: s.optional(s.string(16384)),
      }),
      errs: {
        invalid: "Scope list, key, city, or output path is invalid.",
        forbidden: "No identity is unlocked or output path is unsafe.",
        unavailable: "Local record store or data directory is unavailable.",
      },
      async run(args, env?: CommandRunContext) {
        const activePass = env && typeof env === "object" ? (env as { readonly pass?: ScopedPass }).pass : undefined;
        if (activePass !== undefined) {
          return {
            ok: false,
            error: {
              code: "forbidden",
              retryable: false,
              messageKey: "Scoped passes cannot issue new capability passes.",
              nextStep: 'Run "pol pass grant" directly as the account owner without --pass.',
            },
          };
        }
        const mode = args.mode ?? "service";
        const normalizedCan = normalizeCanItems(args.can, mode === "service");
        if (!Array.isArray(normalizedCan)) return normalizedCan;

        const key = args.key !== undefined && args.key.trim() !== "" ? args.key.trim() : randomKey();
        if (!isKey(key)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "key",
              retryable: false,
              messageKey: `Invalid pass key "${key}".`,
              nextStep: "Pass a valid record key (1-512 URL-safe characters).",
            },
          };
        }

        if (args.ttlSeconds !== undefined && args.ttlSeconds < 1) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "ttlSeconds",
              retryable: false,
              messageKey: "ttlSeconds must be a positive integer.",
              nextStep: "Pass a positive integer number of seconds for ttlSeconds.",
            },
          };
        }
        if (args.end !== undefined && args.end < 1) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "end",
              retryable: false,
              messageKey: "end must be a positive epoch millisecond timestamp.",
              nextStep: "Pass a positive integer timestamp in milliseconds for end.",
            },
          };
        }
        const now = nowOf();
        const ttlEnd = args.ttlSeconds !== undefined ? now + args.ttlSeconds * 1_000 : undefined;
        const end = args.end !== undefined && ttlEnd !== undefined ? Math.min(args.end, ttlEnd) : (args.end ?? ttlEnd);

        let outPath: string | undefined;
        if (args.out !== undefined) {
          const checkedOut = validateOutFile(args.out);
          if (!checkedOut.ok) return checkedOut;
          outPath = checkedOut.path;
        }

        if (mode === "broker") {
          const dataDir = deps.getDataDir?.();
          if (!dataDir || dataDir.trim() === "") {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "Local CLI data directory is unavailable for daemon broker registration.",
                nextStep: 'Pass "--dir <path>" to target a valid local Pol data directory.',
              },
            };
          }
          const resolvedDir = resolve(dataDir);
          const token = base64urlEncode(randomBytes(32));
          const tokenSha256 = sha256Hex(token);
          const effects = args.effects && args.effects.length > 0 ? ([...new Set(args.effects)] as CommandEffect[]) : undefined;
          const existing = readDaemonBrokerGrants(resolvedDir).filter((item) => item.id !== key);
          writeDaemonBrokerGrants(resolvedDir, [
            ...existing,
            {
              id: key,
              tokenSha256,
              allow: normalizedCan,
              ...(effects !== undefined ? { effects } : {}),
              ...(end !== undefined ? { end } : {}),
              createdAt: now,
            },
          ]);
          const socket = readDaemonMeta(resolvedDir)?.socket ?? deriveSocketPath(resolvedDir);
          const city = deps.getCity?.();
          const brokerDoc = {
            $type: DAEMON_BROKER_TYPE,
            v: 1,
            key,
            token,
            dataDir: resolvedDir,
            socket,
            ...(city && city !== "" ? { city } : {}),
            can: normalizedCan,
            ...(effects !== undefined ? { effects } : {}),
            ...(end !== undefined ? { end } : {}),
          };
          const jsonText = stringifyJson(brokerDoc);
          if (outPath !== undefined) {
            writePrivateFile(outPath, jsonText);
            return {
              ok: true,
              data: {
                mode: "broker" as const,
                key,
                can: normalizedCan,
                socket,
                ...(end !== undefined ? { end } : {}),
                file: outPath,
              },
            };
          }
          return {
            ok: true,
            data: {
              mode: "broker" as const,
              key,
              can: normalizedCan,
              socket,
              ...(end !== undefined ? { end } : {}),
              credential: `zu-pass:${base64urlEncode(utf8(jsonText))}`,
            },
          };
        }

        const city = deps.getCity?.()?.trim() ?? "";
        if (city === "") {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "city",
              retryable: false,
              messageKey: "A target city DID is required to issue a cap/grant service pass.",
              nextStep: 'Pass "--city <did-or-url>" or set a default city with "pol config set city <did>".',
            },
          };
        }

        const store = deps.getStore?.();
        if (!store) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: "Local record store is unavailable.",
              nextStep: "Run within an initialized Pol CLI directory.",
            },
          };
        }

        const secret = randomSecretKey();
        const signer = secretKeySigner(secret);
        const who = multikeyToDidKey(signer.pub);
        const body: ValueMap = {
          who,
          can: normalizedCan,
          ...(end !== undefined ? { end } : {}),
        };
        const grantCheck = parsePassGrant(body);
        if (typeof grantCheck === "string") {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "can",
              retryable: false,
              messageKey: `Invalid cap/grant body: ${grantCheck}.`,
              nextStep: 'Use "<service>/<call>" or "<service>/*" entries in service mode, or pass "--mode broker" for local CLI commands.',
            },
          };
        }

        const confirmSvc = !deps.isMcpSession?.() ? deps.getConfirm?.() : undefined;
        const restoreConfirm = confirmSvc ? confirmSvc.setHandler((req) => req.record.type === CAP_GRANT_TYPE) : undefined;

        let header: Awaited<ReturnType<PassStoreLike["write"]>>;
        try {
          header = await store.write({
            type: CAP_GRANT_TYPE,
            key,
            to: city,
            body,
          });
        } catch (err) {
          const mapped = actionErrorOf(err);
          return {
            ok: false,
            error: {
              code: mapped.code,
              retryable: mapped.retryable,
              messageKey: err instanceof Error ? err.message : "Failed to sign cap/grant record.",
              nextStep: mapped.nextStep ?? 'Create or unlock an identity with "pol identity create" before issuing a cap/grant pass.',
            },
          };
        } finally {
          restoreConfirm?.();
        }

        const cap = recordCid(header).toString();
        const credentialDoc = {
          $type: ASSISTANT_CREDENTIAL_TYPE,
          v: 1,
          cap,
          city,
          giver: header.by,
          key,
          who,
          secret: base64urlEncode(secret),
          can: normalizedCan,
          ...(end !== undefined ? { end } : {}),
        };
        const jsonText = stringifyJson(credentialDoc);
        if (outPath !== undefined) {
          writePrivateFile(outPath, jsonText);
          return {
            ok: true,
            data: {
              mode: "service" as const,
              cap,
              who,
              key,
              city,
              can: normalizedCan,
              ...(end !== undefined ? { end } : {}),
              file: outPath,
            },
          };
        }
        return {
          ok: true,
          data: {
            mode: "service" as const,
            cap,
            who,
            key,
            city,
            can: normalizedCan,
            ...(end !== undefined ? { end } : {}),
            credential: `zu-pass:${base64urlEncode(utf8(jsonText))}`,
          },
        };
      },
    },

    list: {
      doc: "List active cap/grant service passes and local daemon broker grants with secrets redacted.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum passes to return")),
        cursor: s.optional(s.doc(s.string(512), "Opaque pagination cursor from a previous pass.list response")),
      }),
      ret: s.object({
        items: s.array(passListItemSchema),
        nextCursor: s.optional(s.string(512)),
      }),
      async run(args) {
        if (args.limit !== undefined && args.limit < 1) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "limit",
              retryable: false,
              messageKey: "limit must be a positive integer.",
              nextStep: "Pass a positive integer for limit.",
            },
          };
        }
        const now = nowOf();
        const items: ListedPassItem[] = [];
        const store = deps.getStore?.();
        const ownerDid = deps.getOwnerDid?.();
        const city = deps.getCity?.();

        if (store) {
          const queryFn = typeof store.localQuery === "function" ? store.localQuery.bind(store) : store.query.bind(store);
          const records = await queryFn({
            ...(ownerDid && ownerDid !== "" ? { by: ownerDid } : {}),
            ...(city && city !== "" ? { to: city } : {}),
            type: CAP_GRANT_TYPE,
          }).catch(() => [] as HeldRecord[]);
          for (const rec of records) {
            if (!rec.body) continue;
            const who = typeof rec.body.who === "string" ? rec.body.who : undefined;
            const rawCan = Array.isArray(rec.body.can)
              ? rec.body.can.filter((entry): entry is string => typeof entry === "string")
              : Array.isArray(rec.body.allow)
                ? rec.body.allow.filter((entry): entry is string => typeof entry === "string")
                : [];
            if (rawCan.length === 0) continue;
            const rawEnd = rec.body.end ?? rec.body.until;
            const end =
              typeof rawEnd === "number" && Number.isFinite(rawEnd)
                ? Math.trunc(rawEnd)
                : typeof rawEnd === "bigint"
                  ? Number(rawEnd)
                  : undefined;
            if (end !== undefined && end <= now) continue;
            items.push({
              kind: "cap/grant",
              key: rec.header.key,
              ...(who !== undefined ? { who } : {}),
              giver: rec.header.by,
              ...(rec.header.to !== undefined ? { city: rec.header.to } : {}),
              cap: rec.cid.toString(),
              can: rawCan,
              ...(end !== undefined ? { end } : {}),
            });
          }
        }

        const dataDir = deps.getDataDir?.();
        if (dataDir && dataDir.trim() !== "") {
          const brokers = readDaemonBrokerGrants(dataDir);
          for (const broker of brokers) {
            if (broker.end !== undefined && broker.end <= now) continue;
            items.push({
              kind: "broker",
              key: broker.id,
              can: broker.allow,
              ...(broker.end !== undefined ? { end: broker.end } : {}),
            });
          }
        }

        items.sort((a, b) => (a.kind === b.kind ? a.key.localeCompare(b.key) : a.kind.localeCompare(b.kind)));
        const paged = paginatePassItems(items, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            items: [...paged.items],
            ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
          },
        };
      },
    },

    revoke: {
      doc: "Revoke an active cap/grant pass record and/or delete a local daemon broker grant.",
      effect: "write",
      confirm: (args) => ({
        title: `Revoke capability pass "${args.key}"?`,
        rows: [["Key", args.key], ...(args.kind ? ([["Kind", args.kind]] as [string, string][]) : [])],
        yes: "Revoke",
      }),
      args: s.object({
        key: s.doc(s.text(512), "Record key or broker grant ID to revoke"),
        kind: s.optional(s.doc(s.oneOf("cap/grant", "broker"), 'Optional target kind ("cap/grant" or "broker")')),
      }),
      ret: s.object({
        key: s.string(512),
        revokedCapGrant: s.boolean(),
        revokedBroker: s.boolean(),
      }),
      errs: {
        invalid: "Pass key is malformed.",
        not_found: "No matching active pass or broker grant was found.",
        forbidden: "No identity is unlocked to sign cap/grant removal.",
      },
      async run(args) {
        const key = args.key.trim();
        if (!isKey(key)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "key",
              retryable: false,
              messageKey: `Invalid pass key "${key}".`,
              nextStep: 'Run "pol pass list" to inspect active pass keys.',
            },
          };
        }

        let revokedCapGrant = false;
        let revokedBroker = false;

        if (args.kind === undefined || args.kind === "broker") {
          const dataDir = deps.getDataDir?.();
          if (dataDir && dataDir.trim() !== "") {
            const existing = readDaemonBrokerGrants(dataDir);
            const remaining = existing.filter((entry) => entry.id !== key);
            if (remaining.length < existing.length) {
              writeDaemonBrokerGrants(dataDir, remaining);
              revokedBroker = true;
            }
          }
        }

        if (args.kind === undefined || args.kind === "cap/grant") {
          const store = deps.getStore?.();
          if (store) {
            const ownerDid = deps.getOwnerDid?.();
            const city = deps.getCity?.();
            const queryFn = typeof store.localQuery === "function" ? store.localQuery.bind(store) : store.query.bind(store);
            const matching = await queryFn({
              ...(ownerDid && ownerDid !== "" ? { by: ownerDid } : {}),
              type: CAP_GRANT_TYPE,
              key,
            }).catch(() => [] as HeldRecord[]);
            const active = matching.find((rec) => rec.body !== undefined);
            if (active || args.kind === "cap/grant") {
              const targetTo = active?.header.to ?? (city && city !== "" ? city : undefined);
              try {
                await store.remove({
                  type: CAP_GRANT_TYPE,
                  key,
                  ...(targetTo !== undefined ? { to: targetTo } : {}),
                });
                revokedCapGrant = true;
              } catch (err) {
                if (args.kind === "cap/grant" || !revokedBroker) {
                  return {
                    ok: false,
                    error: {
                      code: "forbidden",
                      retryable: false,
                      messageKey: err instanceof Error ? err.message : "Failed to sign cap/grant revocation.",
                      nextStep: "Unlock the giver identity before revoking a cap/grant pass.",
                    },
                  };
                }
              }
            }
          }
        }

        if (!revokedCapGrant && !revokedBroker) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "key",
              retryable: false,
              messageKey: `No active pass or broker grant found for key "${key}".`,
              nextStep: 'Run "pol pass list" to inspect active passes and broker grants.',
            },
          };
        }

        return {
          ok: true,
          data: {
            key,
            revokedCapGrant,
            revokedBroker,
          },
        };
      },
    },

    inspect: {
      doc: "Parse a capability pass or assistant credential and display non-secret metadata.",
      effect: "read",
      args: s.object({
        pass: s.doc(s.text(16384), "Pass token, JSON object, or credential file path"),
        limit: s.optional(s.doc(s.int(), "Optional maximum scope entries to return in allow")),
        cursor: s.optional(s.doc(s.string(256), "Optional 0-based scope pagination cursor")),
      }),
      ret: s.object({
        signed: s.boolean(),
        allow: s.array(s.string(256)),
        hasHolderKey: s.boolean(),
        isBrokerToken: s.boolean(),
        who: s.optional(s.string(256)),
        issuer: s.optional(s.string(256)),
        city: s.optional(s.string(256)),
        cap: s.optional(s.string(256)),
        key: s.optional(s.string(512)),
        effects: s.optional(s.array(s.oneOf("read", "write"))),
        until: s.optional(s.int()),
        nextCursor: s.optional(s.string(256)),
      }),
      errs: {
        invalid: "Pass token or credential file is malformed or unreadable.",
      },
      async run(args) {
        let parsed: ScopedPass;
        try {
          parsed = parsePass(args.pass);
        } catch (err) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "pass",
              retryable: false,
              messageKey: formatPassError(err),
              nextStep: "Provide a valid cap/grant pass token, JSON payload, or regular credential file.",
            },
          };
        }
        const startOffset =
          args.cursor !== undefined && args.cursor.trim() !== "" ? Math.max(0, Number.parseInt(args.cursor.trim(), 10) || 0) : 0;
        const slicedAllow =
          args.limit !== undefined ? parsed.allow.slice(startOffset, startOffset + args.limit) : parsed.allow.slice(startOffset);
        const nextOffset = startOffset + slicedAllow.length;
        const nextCursor = args.limit !== undefined && nextOffset < parsed.allow.length ? String(nextOffset) : undefined;
        const who = parsed.holderDid ?? parsed.grantee;
        return {
          ok: true,
          data: {
            signed: parsed.signed,
            ...(who !== undefined ? { who } : {}),
            ...(parsed.issuer !== undefined ? { issuer: parsed.issuer } : {}),
            ...(parsed.city !== undefined ? { city: parsed.city } : {}),
            ...(parsed.capCid !== undefined ? { cap: parsed.capCid } : {}),
            ...(parsed.key !== undefined ? { key: parsed.key } : {}),
            allow: [...slicedAllow],
            ...(parsed.effects !== undefined ? { effects: [...parsed.effects] } : {}),
            ...(parsed.until !== undefined ? { until: parsed.until } : {}),
            hasHolderKey: Boolean(parsed.holderSecret && parsed.holderSecret.byteLength === 32),
            isBrokerToken: parsed.brokerToken !== undefined,
            ...(nextCursor !== undefined ? { nextCursor } : {}),
          },
        };
      },
    },
  });
}
