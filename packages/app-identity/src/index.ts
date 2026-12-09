import type {} from "@pol/device";
import type {} from "@pol/upgrade/device";
import { deriveInitialVault, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import { type HeadlessIdentityConfig, IdentityService } from "./model.ts";

export {
  type AccountOutput,
  type IdentityCommandOps,
  type IdentityCommands,
  identityCommands,
  type WhoamiOutput,
} from "./commands.ts";
export { type Held, type KeyNote, type Keys, keysHere } from "./keys.ts";
export {
  CARD_TYPE,
  type ClaimHandleInput,
  type CreateIdentityInput,
  type CreateIdentityResult,
  type GiveLoginOptions,
  type GiveLoginPreview,
  type GiveLoginResult,
  type HeadlessIdentityConfig,
  type IdentityAccount,
  type IdentityLoginActions,
  type IdentityModel,
  IdentityService,
  type IdentitySnapshot,
  NAME_TYPE,
  type ReceiveLoginComparison,
  type ReceiveLoginOptions,
  type SetProfileInput,
  type WhoamiView,
} from "./model.ts";
export {
  accountOf,
  type ClaimHandleResult,
  checkNumber,
  claimedAlsoKnownAs,
  claimPlcHandle,
  epkOf,
  latestOperation,
  normalizeLoginCode,
  postSealedWithRetry,
  type RecoverEnv,
  type Rotation,
  readRecoveryKey,
  recoverWithKey,
  recoveryText,
  removeRefusal,
  spacedDigits,
} from "./recovery.ts";

export const name = "app-identity";
export const Config = IdentityService.Config;
export const about = IdentityService.about;

export async function apply(ctx: Context, config: HeadlessIdentityConfig): Promise<void> {
  await ctx.use(IdentityService, config);
  ctx.inject(["identity"], (inner) => {
    inner.provide("model.identity", inner.identity);
  });
  if (!config.passive && config.registerUpgrade) {
    ctx.inject(["identity", "upgrade", "store"], (inner) => {
      const directory = (config.directory !== "" ? config.directory : inner.store.directory || "https://plc.zuzalu.ink").replace(/\/$/, "");
      const city = config.city || inner.get("city")?.now().did || "";
      inner.upgrade.model({
        city,
        submit: async (did, op) => {
          if (config.local) throw new Error("offline (--local mode)");
          await submitOperation(directory, did, op);
        },
        isCurrentKey: async (did, pub) => {
          if (config.local) return false;
          return inner.store.resolver.isCurrentKey(did, pub);
        },
        async keep(held) {
          const vault = held.rotation !== undefined ? await deriveInitialVault(held.did, held.rotation.secret) : undefined;
          await inner.identity.keysStore().save({ ...held, ...(vault !== undefined ? { vault } : {}) });
          await inner.identity.commands.unlock.run({ did: held.did });
        },
        olds: async () => [],
        readOld: async () => [],
      });
    });
  }
}
