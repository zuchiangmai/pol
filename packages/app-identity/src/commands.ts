import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, refused, s } from "@pol/app-kit";
import type {
  ClaimHandleInput,
  CreateIdentityInput,
  CreateIdentityResult,
  GiveLoginPreview,
  GiveLoginResult,
  IdentityAccount,
  IdentityLoginActions,
  SetProfileInput,
  WhoamiView,
} from "./model.ts";
import type { ClaimHandleResult } from "./recovery.ts";

export interface IdentityCommandOps {
  whoami(): Promise<WhoamiView | null>;
  accounts(): Promise<readonly IdentityAccount[]>;
  create(input?: CreateIdentityInput): Promise<CreateIdentityResult>;
  unlock(did?: string): Promise<WhoamiView | null>;
  signOut(): Promise<void>;
  removeAccount(did?: string, options?: { readonly force?: boolean | undefined }): Promise<void>;
  readonly login: IdentityLoginActions;
  claimHandle(input?: string | ClaimHandleInput): Promise<ClaimHandleResult>;
  setProfile(input: SetProfileInput): Promise<WhoamiView>;
}

const whoamiSchema = s.object({
  did: s.doc(s.string(), "Decentralized identifier of the account"),
  unlocked: s.doc(s.boolean(), "True when the signing key is unlocked in this process"),
  name: s.optional(s.doc(s.string(), "City short name if claimed")),
  handle: s.optional(s.doc(s.string(), "Domain handle if claimed")),
  nickname: s.optional(s.doc(s.string(), "Display nickname on the city card")),
  homeCity: s.optional(s.doc(s.string(), "Home city DID")),
  city: s.optional(s.doc(s.string(), "Active city DID")),
  recovery: s.doc(s.oneOf("unsaved", "kept", "none"), "Recovery key backup status"),
});

const accountSchema = s.object({
  did: s.doc(s.string(), "Decentralized identifier of the account"),
  active: s.doc(s.boolean(), "True when this account is currently active"),
  name: s.optional(s.doc(s.string(), "City short name")),
  handle: s.optional(s.doc(s.string(), "Domain handle")),
  homeCity: s.optional(s.doc(s.string(), "Home city DID")),
  hasRecoveryKey: s.doc(s.boolean(), "True when this device holds the recovery key"),
  recoverySaved: s.doc(s.boolean(), "True when the recovery key has been confirmed saved"),
  used: s.optional(s.doc(s.int(), "Timestamp in milliseconds when last used")),
});

function serializeWhoami(view: WhoamiView) {
  return {
    did: view.did,
    unlocked: view.unlocked,
    ...(view.name !== null ? { name: view.name } : {}),
    ...(view.handle !== null ? { handle: view.handle } : {}),
    ...(view.nickname !== null ? { nickname: view.nickname } : {}),
    ...(view.homeCity !== null ? { homeCity: view.homeCity } : {}),
    ...(view.city !== null ? { city: view.city } : {}),
    recovery: view.recovery,
  };
}

function serializeAccount(item: IdentityAccount) {
  return {
    did: item.did,
    active: item.active,
    ...(item.name !== null ? { name: item.name } : {}),
    ...(item.handle !== null ? { handle: item.handle } : {}),
    ...(item.homeCity !== null ? { homeCity: item.homeCity } : {}),
    hasRecoveryKey: item.hasRecoveryKey,
    recoverySaved: item.recoverySaved,
    ...(item.used !== null ? { used: item.used } : {}),
  };
}

export type WhoamiOutput = ReturnType<typeof serializeWhoami>;
export type AccountOutput = ReturnType<typeof serializeAccount>;

interface Args {
  readonly whoami: Readonly<Record<string, never>>;
  readonly accounts: { readonly limit?: number; readonly cursor?: string };
  readonly create: {
    readonly name?: string;
    readonly nickname?: string;
    readonly city?: string;
    readonly directory?: string;
    readonly host?: string;
    readonly dev?: boolean;
    readonly submitPlc?: boolean;
    readonly saveRecovery?: boolean;
  };
  readonly unlock: { readonly did?: string };
  readonly signOut: Readonly<Record<string, never>>;
  readonly removeAccount: { readonly did?: string; readonly force?: boolean };
  readonly receiveLogin: { readonly host?: string; readonly timeoutMs?: number; readonly intervalMs?: number };
  readonly previewGiveLogin: { readonly code: string; readonly did?: string };
  readonly giveLogin: { readonly code: string; readonly did?: string };
  readonly recoverLogin: { readonly account: string; readonly recoveryKey: string; readonly directory?: string; readonly dev?: boolean };
  readonly claimHandle: { readonly handle?: string; readonly city?: string; readonly directory?: string };
  readonly setProfile: {
    readonly nickname?: string;
    readonly handle?: string;
    readonly avatarBytes?: Uint8Array;
    readonly avatarMime?: string;
    readonly clearAvatar?: boolean;
    readonly city?: string;
  };
}

interface Ret {
  readonly whoami: { readonly active?: WhoamiOutput };
  readonly accounts: { readonly accounts: readonly AccountOutput[]; readonly nextCursor?: string };
  readonly create: { readonly did: string; readonly name?: string; readonly nickname?: string; readonly recoveryKey: string };
  readonly unlock: { readonly active: WhoamiOutput };
  readonly signOut: { readonly signedOut: boolean };
  readonly removeAccount: { readonly removed: boolean; readonly did?: string };
  readonly receiveLogin: { readonly active: WhoamiOutput };
  readonly previewGiveLogin: GiveLoginPreview;
  readonly giveLogin: GiveLoginResult;
  readonly recoverLogin: { readonly active: WhoamiOutput };
  readonly claimHandle: { readonly result: ClaimHandleResult };
  readonly setProfile: { readonly active: WhoamiOutput };
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function paginateAccounts(
  all: readonly AccountOutput[],
  args: { readonly limit?: number; readonly cursor?: string },
): { readonly accounts: readonly AccountOutput[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { accounts: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => item.did === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const accounts = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + accounts.length >= all.length) return { accounts };
  const last = accounts.at(-1)?.did ?? "";
  const nextCursor = last !== "" && all.filter((item) => item.did === last).length === 1 ? last : String(start + accounts.length);
  return { accounts, nextCursor };
}

export const settingsCommands = ["whoami", "accounts", "setProfile"] as const satisfies readonly (keyof ReturnType<
  typeof identityCommands
>)[];

export function identityCommands(ops: IdentityCommandOps) {
  return defineCommands<Args, Ret>({
    whoami: {
      doc: "Return the active identity on this device, if any.",
      effect: "read",
      args: s.object({}),
      ret: s.doc(
        s.object({ active: s.optional(whoamiSchema) }),
        "If no account is active, open Accounts in pol tui --local to switch, or choose Sign In in pol tui --city <url>.",
      ),
      nextStep: "Check device storage availability and try identity.whoami again.",
      async run() {
        const active = await ops.whoami();
        return { ok: true as const, data: { ...(active ? { active: serializeWhoami(active) } : {}) } };
      },
    },
    accounts: {
      doc: "List all accounts stored in this device's keyring.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.doc(
        s.object({
          accounts: s.array(accountSchema, Number.MAX_SAFE_INTEGER),
          nextCursor: s.optional(s.string()),
        }),
        "To add an account, run pol tui --city <url> and choose Sign In.",
      ),
      nextStep: "Check device keyring storage and try identity.accounts again.",
      async run(args) {
        const list = (await ops.accounts()).map(serializeAccount);
        const page = paginateAccounts(list, args);
        return {
          ok: true as const,
          data: {
            accounts: page.accounts,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    create: {
      doc: "Create a new DID identity, save it to the device keyring, and unlock it.",
      effect: "write",
      args: s.object({
        name: s.optional(s.doc(s.string(64), "Optional city short name (2-32 lowercase letters, numbers, hyphens)")),
        nickname: s.optional(s.doc(s.string(80), "Optional display nickname")),
        city: s.optional(s.doc(s.string(128), "Optional target city DID")),
        directory: s.optional(s.doc(s.string(256), "Optional PLC directory URL")),
        host: s.optional(s.doc(s.string(256), "Optional city host URL")),
        dev: s.optional(s.doc(s.boolean(), "Use development handle resolution")),
        submitPlc: s.optional(s.doc(s.boolean(), "Submit genesis operation to PLC directory (default true)")),
        saveRecovery: s.optional(s.doc(s.boolean(), "Mark recovery key as already backed up")),
      }),
      ret: s.object({
        did: s.string(),
        name: s.optional(s.string()),
        nickname: s.optional(s.string()),
        recoveryKey: s.string(),
      }),
      errs: {
        invalid: "The requested short name does not match 2-32 lowercase letters, numbers, or hyphens.",
        offline: "Could not reach the PLC directory to submit the genesis operation.",
      },
      nextStep: "Verify the name format and directory connectivity, then retry identity.create.",
      async run(args) {
        const created = await ops.create(args);
        return {
          ok: true as const,
          data: {
            did: created.did,
            ...(created.name !== null ? { name: created.name } : {}),
            ...(created.nickname !== null ? { nickname: created.nickname } : {}),
            recoveryKey: created.recoveryKey,
          },
        };
      },
    },
    unlock: {
      doc: "Unlock a saved account. After signing out, choose a DID from identity.accounts.",
      effect: "write",
      args: s.object({
        did: s.optional(s.doc(s.string(128), "DID to unlock. Defaults to the active account.")),
      }),
      ret: s.object({ active: whoamiSchema }),
      errs: {
        not_found: "No active account or the selected DID is missing from this device.",
        conflict: "The selected account did not unlock.",
      },
      async run({ did }) {
        const active = await ops.unlock(did);
        if (!active) {
          return refused(
            "not_found",
            did ? "Account not found." : "No active account.",
            "did",
            "Run pol identity accounts, then pol identity unlock --did <DID>.",
          );
        }
        if (!active.unlocked || (did !== undefined && active.did !== did)) {
          return refused("conflict", "The selected account did not unlock.", "did", "Check identity.accounts and retry identity.unlock.");
        }
        return { ok: true, data: { active: serializeWhoami(active) } };
      },
      nextStep: "Check device keyring availability and retry identity.unlock.",
    },
    signOut: {
      doc: "Deactivate the active identity on this device without deleting its key.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ signedOut: s.boolean() }),
      nextStep: "Retry identity.signOut after checking device keyring access.",
      async run() {
        await ops.signOut();
        return { ok: true as const, data: { signedOut: true } };
      },
    },
    removeAccount: {
      doc: "Permanently remove an account from this device's keyring.",
      effect: "write",
      confirm: true,
      args: s.object({
        did: s.optional(s.doc(s.string(128), "DID of the account to remove; defaults to the active account")),
        force: s.optional(s.doc(s.boolean(), "Remove even if the recovery key has not been marked saved")),
      }),
      ret: s.object({ removed: s.boolean(), did: s.optional(s.string()) }),
      errs: {
        conflict: "Recovery key is unsaved; back it up or pass force: true.",
      },
      async run({ did, force }) {
        try {
          await ops.removeAccount(did, { force });
          return { ok: true as const, data: { removed: true, ...(did !== undefined ? { did } : {}) } };
        } catch (err) {
          return fail(err, "Save the recovery key first or pass force: true if you intentionally want to discard it.", {
            code: "conflict",
          });
        }
      },
    },
    receiveLogin: {
      doc: "Open a login relay room and wait to receive a sealed identity from another device.",
      effect: "write",
      args: s.object({
        host: s.optional(s.doc(s.string(256), "Relay host URL")),
        timeoutMs: s.optional(s.doc(s.int(), "Maximum wait time in milliseconds")),
        intervalMs: s.optional(s.doc(s.int(), "Polling interval in milliseconds")),
      }),
      ret: s.object({ active: whoamiSchema }),
      errs: {
        unavailable: "Login code expired before another device delivered the key.",
        offline: "Could not reach the relay host.",
      },
      async run(args, env) {
        try {
          const active = await ops.login.receive({
            ...(args.host !== undefined ? { host: args.host } : {}),
            ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
            ...(args.intervalMs !== undefined ? { intervalMs: args.intervalMs } : {}),
            ...(env?.signal !== undefined ? { signal: env.signal } : {}),
            ...(env?.emit !== undefined
              ? {
                  onCode: (info) => {
                    env.emit?.({
                      type: "login_code",
                      url: info.url,
                      roomUrl: info.roomUrl,
                      until: info.until,
                    });
                  },
                  confirm: (comparison) => {
                    env.emit?.({
                      type: "login_check",
                      did: comparison.did,
                      checkNumber: comparison.checkNumber,
                      replaces: comparison.replaces,
                    });
                    return true;
                  },
                }
              : {}),
          });
          return { ok: true as const, data: { active: serializeWhoami(active) } };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (env?.signal?.aborted || msg.toLowerCase().includes("cancelled")) {
            return {
              ok: false as const,
              error: {
                code: "unavailable" as const,
                retryable: true,
                messageKey: "Login cancelled.",
                nextStep: "Start identity.receiveLogin again when ready.",
              },
            };
          }
          const isTimeout = msg.toLowerCase().includes("expired");
          return fail(
            err,
            isTimeout
              ? "Start identity.receiveLogin again to generate a fresh login code."
              : "Check relay host connectivity and retry identity.receiveLogin.",
            isTimeout ? { code: "unavailable" } : undefined,
          );
        }
      },
    },
    previewGiveLogin: {
      doc: "Validate a login code and preview the target site and check number without sending the key.",
      effect: "read",
      args: s.object({
        code: s.doc(s.text(2048), "Login code or /link URL from the receiving device"),
        did: s.optional(s.doc(s.string(128), "Optional account DID to share")),
      }),
      ret: s.object({
        did: s.string(),
        site: s.string(),
        city: s.optional(s.string()),
        name: s.optional(s.string()),
        checkNumber: s.string(),
      }),
      errs: {
        invalid: "The provided string is not a valid login code.",
        forbidden: "No identity is available on this device.",
      },
      async run({ code, did }) {
        try {
          return { ok: true, data: await ops.login.previewGive(code, { did }) };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isBadCode = msg.includes("not a login code");
          return fail(
            err,
            isBadCode
              ? "Pass the full login URL or relay code shown on the receiving device."
              : "Ensure an identity is unlocked on this device and retry identity.previewGiveLogin.",
            isBadCode ? { code: "invalid", field: "code" } : undefined,
          );
        }
      },
    },
    giveLogin: {
      doc: "Seal and send this device's identity to a receiving device's login code.",
      effect: "write",
      confirm: true,
      args: s.object({
        code: s.doc(s.text(2048), "Login code or /link URL from the receiving device"),
        did: s.optional(s.doc(s.string(128), "Optional account DID to share")),
      }),
      ret: s.object({
        did: s.string(),
        site: s.string(),
        city: s.optional(s.string()),
        checkNumber: s.string(),
      }),
      errs: {
        invalid: "The provided string is not a valid login code.",
        conflict: "This login code was already used.",
        offline: "Could not reach the relay host.",
      },
      async run({ code, did }) {
        try {
          return { ok: true, data: await ops.login.give(code, { did }) };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isBadCode = msg.includes("not a login code");
          const isUsed = msg.includes("used already");
          return fail(
            err,
            isBadCode
              ? "Pass the full login URL or relay code shown on the receiving device."
              : isUsed
                ? "Generate a new login code on the receiving device and retry identity.giveLogin."
                : "Verify relay connectivity and retry identity.giveLogin.",
            isBadCode ? { code: "invalid", field: "code" } : isUsed ? { code: "conflict", field: "code" } : undefined,
          );
        }
      },
    },
    recoverLogin: {
      doc: "Recover an identity on this device using its recovery key and rotate a fresh signing key.",
      effect: "write",
      args: s.object({
        account: s.doc(s.text(256), "Account DID, @handle, city short name, or zu-recovery URI"),
        recoveryKey: s.doc(s.text(512), "Recovery key text (p256:... or zu-recovery:...)"),
        directory: s.optional(s.doc(s.string(256), "Optional PLC directory URL")),
        dev: s.optional(s.doc(s.boolean(), "Use development handle resolution")),
      }),
      ret: s.object({ active: whoamiSchema }),
      errs: {
        invalid: "The recovery key text is malformed or does not match this account.",
        not_found: "No identity matches the given handle or DID.",
      },
      async run({ account, recoveryKey, directory, dev }) {
        try {
          const active = await ops.login.recover(account, recoveryKey, { directory, dev });
          return { ok: true as const, data: { active: serializeWhoami(active) } };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isBadKey = msg.includes("not a recovery key");
          return fail(
            err,
            isBadKey
              ? "Pass the full p256:... recovery key or zu-recovery:... URI from your recovery sheet."
              : "Check the account handle/DID, recovery key, and PLC directory connectivity, then retry.",
            isBadKey ? { code: "invalid", field: "recoveryKey" } : undefined,
          );
        }
      },
    },
    claimHandle: {
      doc: "Claim a city short name or PLC domain handle for the active identity.",
      effect: "write",
      args: s.object({
        handle: s.optional(s.doc(s.string(256), "City short name or domain handle to claim")),
        city: s.optional(s.doc(s.string(128), "Optional city DID")),
        directory: s.optional(s.doc(s.string(256), "Optional PLC directory URL")),
      }),
      ret: s.object({ result: s.oneOf("claimed", "same", "none", "no-key") }),
      errs: {
        forbidden: "No identity is unlocked on this device.",
        invalid: "The requested handle format is invalid.",
      },
      nextStep: "Check that an identity is unlocked and the handle is valid, then retry identity.claimHandle.",
      async run(args) {
        return { ok: true as const, data: { result: await ops.claimHandle(args) } };
      },
    },
    setProfile: {
      doc: "Update the active identity's display nickname, handle, or avatar.",
      effect: "write",
      args: s.object({
        nickname: s.optional(s.doc(s.string(80), "Display nickname")),
        handle: s.optional(s.doc(s.string(256), "City short name or domain handle")),
        avatarBytes: s.optional(s.doc(s.bytes(5_000_000), "Raw avatar image bytes")),
        avatarMime: s.optional(s.doc(s.string(128), "MIME type for avatarBytes (e.g. image/png)")),
        clearAvatar: s.optional(s.doc(s.boolean(), "Set true to remove the current avatar")),
        city: s.optional(s.doc(s.string(128), "Optional city DID")),
      }),
      ret: s.object({ active: whoamiSchema }),
      errs: {
        forbidden: "No identity is unlocked on this device.",
        invalid: "avatarBytes requires a non-empty avatarMime.",
      },
      nextStep: "Ensure an identity is unlocked and retry identity.setProfile.",
      async run(args) {
        if (args.avatarBytes !== undefined && (!args.avatarMime || args.avatarMime.trim() === "")) {
          return refused(
            "invalid",
            "Avatar MIME type is required when avatarBytes is provided.",
            "avatarMime",
            "Pass avatarMime (such as 'image/png' or 'image/jpeg') alongside avatarBytes.",
          );
        }
        const active = await ops.setProfile({
          ...(args.nickname !== undefined ? { nickname: args.nickname } : {}),
          ...(args.handle !== undefined ? { handle: args.handle } : {}),
          ...(args.city !== undefined ? { city: args.city } : {}),
          ...(args.clearAvatar === true
            ? { avatar: null }
            : args.avatarBytes !== undefined && args.avatarMime !== undefined
              ? { avatar: { bytes: args.avatarBytes, mime: args.avatarMime } }
              : {}),
        });
        return { ok: true as const, data: { active: serializeWhoami(active) } };
      },
    },
  });
}

export type IdentityCommands = ReturnType<typeof identityCommands>;
