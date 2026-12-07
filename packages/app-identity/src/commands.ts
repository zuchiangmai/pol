import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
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

export interface WhoamiOutput {
  readonly did: string;
  readonly unlocked: boolean;
  readonly name?: string;
  readonly handle?: string;
  readonly nickname?: string;
  readonly homeCity?: string;
  readonly city?: string;
  readonly recovery: WhoamiView["recovery"];
}

export interface AccountOutput {
  readonly did: string;
  readonly active: boolean;
  readonly name?: string;
  readonly handle?: string;
  readonly homeCity?: string;
  readonly hasRecoveryKey: boolean;
  readonly recoverySaved: boolean;
  readonly used?: number;
}

function serializeWhoami(view: WhoamiView): WhoamiOutput {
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

function serializeAccount(item: IdentityAccount): AccountOutput {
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

interface IdentityCommandArgs {
  readonly whoami: Readonly<Record<string, never>>;
  readonly accounts: Readonly<Record<string, never>>;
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

interface IdentityCommandRet {
  readonly whoami: { readonly active?: WhoamiOutput };
  readonly accounts: { readonly accounts: readonly AccountOutput[] };
  readonly create: { readonly did: string; readonly name?: string; readonly nickname?: string; readonly recoveryKey: string };
  readonly unlock: { readonly active?: WhoamiOutput };
  readonly signOut: { readonly signedOut: boolean };
  readonly removeAccount: { readonly removed: boolean; readonly did?: string };
  readonly receiveLogin: { readonly active: WhoamiOutput };
  readonly previewGiveLogin: GiveLoginPreview;
  readonly giveLogin: GiveLoginResult;
  readonly recoverLogin: { readonly active: WhoamiOutput };
  readonly claimHandle: { readonly result: ClaimHandleResult };
  readonly setProfile: { readonly active: WhoamiOutput };
}

export function identityCommands(ops: IdentityCommandOps) {
  return defineCommands<IdentityCommandArgs, IdentityCommandRet>({
    whoami: {
      doc: "Return the active identity on this device, if any.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ active: s.optional(whoamiSchema) }),
      async run(): Promise<ActionOutcome<{ readonly active?: WhoamiOutput }>> {
        try {
          const active = await ops.whoami();
          return { ok: true, data: active ? { active: serializeWhoami(active) } : {} };
        } catch (err) {
          return fail(err, "Check device storage availability and try identity.whoami again.");
        }
      },
    },
    accounts: {
      doc: "List all accounts stored in this device's keyring.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ accounts: s.array(accountSchema) }),
      async run(): Promise<ActionOutcome<{ readonly accounts: readonly AccountOutput[] }>> {
        try {
          const list = await ops.accounts();
          return { ok: true, data: { accounts: list.map(serializeAccount) } };
        } catch (err) {
          return fail(err, "Check device keyring storage and try identity.accounts again.");
        }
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
      async run(args): Promise<
        ActionOutcome<{
          readonly did: string;
          readonly name?: string;
          readonly nickname?: string;
          readonly recoveryKey: string;
        }>
      > {
        try {
          const created = await ops.create(args);
          return {
            ok: true,
            data: {
              did: created.did,
              ...(created.name !== null ? { name: created.name } : {}),
              ...(created.nickname !== null ? { nickname: created.nickname } : {}),
              recoveryKey: created.recoveryKey,
            },
          };
        } catch (err) {
          return fail(err, "Verify the name format and directory connectivity, then retry identity.create.");
        }
      },
    },
    unlock: {
      doc: "Unlock an account from this device's keyring and make it active.",
      effect: "write",
      args: s.object({
        did: s.optional(s.doc(s.string(128), "DID of the account to unlock; defaults to the active account")),
      }),
      ret: s.object({ active: s.optional(whoamiSchema) }),
      errs: {
        not_found: "The specified DID is not in this device's keyring.",
      },
      async run({ did }): Promise<ActionOutcome<{ readonly active?: WhoamiOutput }>> {
        try {
          const active = await ops.unlock(did);
          return { ok: true, data: active ? { active: serializeWhoami(active) } : {} };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const isMissing = msg.includes("not in this device keyring");
          return fail(
            err,
            isMissing
              ? "Run identity.accounts to list DIDs stored on this device."
              : "Check device keyring availability and retry identity.unlock.",
            isMissing ? { code: "not_found", field: "did" } : undefined,
          );
        }
      },
    },
    signOut: {
      doc: "Deactivate the active identity on this device without deleting its key.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ signedOut: s.boolean() }),
      async run(): Promise<ActionOutcome<{ readonly signedOut: boolean }>> {
        try {
          await ops.signOut();
          return { ok: true, data: { signedOut: true } };
        } catch (err) {
          return fail(err, "Retry identity.signOut after checking device keyring access.");
        }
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
      async run({ did, force }): Promise<ActionOutcome<{ readonly removed: boolean; readonly did?: string }>> {
        try {
          await ops.removeAccount(did, { force });
          return { ok: true, data: { removed: true, ...(did !== undefined ? { did } : {}) } };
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
      async run(args, env): Promise<ActionOutcome<{ readonly active: WhoamiOutput }>> {
        try {
          const active = await ops.login.receive({
            ...(args.host !== undefined ? { host: args.host } : {}),
            ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
            ...(args.intervalMs !== undefined ? { intervalMs: args.intervalMs } : {}),
            ...(env?.signal !== undefined ? { signal: env.signal } : {}),
          });
          return { ok: true, data: { active: serializeWhoami(active) } };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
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
      async run({ code, did }): Promise<ActionOutcome<GiveLoginPreview>> {
        try {
          const preview = await ops.login.previewGive(code, { did });
          return { ok: true, data: preview };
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
      async run({ code, did }): Promise<ActionOutcome<GiveLoginResult>> {
        try {
          const result = await ops.login.give(code, { did });
          return { ok: true, data: result };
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
      async run({ account, recoveryKey, directory, dev }): Promise<ActionOutcome<{ readonly active: WhoamiOutput }>> {
        try {
          const active = await ops.login.recover(account, recoveryKey, { directory, dev });
          return { ok: true, data: { active: serializeWhoami(active) } };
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
      async run(args): Promise<ActionOutcome<{ readonly result: ClaimHandleResult }>> {
        try {
          const result = await ops.claimHandle(args);
          return { ok: true, data: { result } };
        } catch (err) {
          return fail(err, "Check that an identity is unlocked and the handle is valid, then retry identity.claimHandle.");
        }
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
      async run(args): Promise<ActionOutcome<{ readonly active: WhoamiOutput }>> {
        if (args.avatarBytes !== undefined && (!args.avatarMime || args.avatarMime.trim() === "")) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "avatarMime",
              retryable: false,
              messageKey: "Avatar MIME type is required when avatarBytes is provided.",
              nextStep: "Pass avatarMime (such as 'image/png' or 'image/jpeg') alongside avatarBytes.",
            },
          };
        }
        try {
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
          return { ok: true, data: { active: serializeWhoami(active) } };
        } catch (err) {
          return fail(err, "Ensure an identity is unlocked and retry identity.setProfile.");
        }
      },
    },
  });
}

export type IdentityCommands = ReturnType<typeof identityCommands>;
