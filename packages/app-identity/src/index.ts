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
}
