// 播客 R2 托管 (`@pol-market/podcast-r2`): optional S3 / Cloudflare R2
// self-hosting and client-side encrypted vault plugin for `@pol-market/podcast`.
//
// Object layer run inside an SES compartment: keeps S3 credentials and the
// 256-bit master encryption key inside encrypted device-local `ctx.data`
// (`pod-r2/config`), exposing `model.podcast-r2` to its trusted client adapter.

import { type AppContext, cell, type Grants, local, PAGE_SERVICES, refusal, s } from "@pol/app-kit";
import { toHex } from "@pol/zu";
import type { PodcastR2Model, R2BucketConfig, R2ConfigInput } from "./model.ts";

export type { PodcastR2Model, R2BucketConfig, R2ConfigInput } from "./model.ts";
export { types } from "./types.ts";

export const name = "podcast-r2";

export const inject = {
  required: [...PAGE_SERVICES, "data", "random"],
} as const;

export const grants: Grants = {
  data: { read: ["pod-r2/config"], write: ["pod-r2/config"] },
};

type R2Ctx = AppContext<(typeof inject.required)[number]>;

const ConfigSchema = s.object({
  endpoint: s.string(500),
  region: s.string(64),
  bucket: s.string(128),
  accessKeyId: s.string(200),
  secretAccessKey: s.string(300),
  publicBaseUrl: s.string(500),
  encryptVault: s.boolean(),
  vaultKeyHex: s.string(64),
  lastSyncedAt: s.optional(s.int()),
});

const ConfigStore = local("pod-r2/config", ConfigSchema);

export function apply(ctx: R2Ctx): void {
  const freshVaultKey = (): string => toHex(ctx.random.bytes(32));

  const emptyConfig = (): R2BucketConfig => ({
    endpoint: "",
    region: "auto",
    bucket: "podcast",
    accessKeyId: "",
    secretAccessKey: "",
    publicBaseUrl: "",
    encryptVault: true,
    vaultKeyHex: freshVaultKey(),
  });

  const configCell = cell<R2BucketConfig>(emptyConfig());

  void (async () => {
    const list = await ConfigStore.list(ctx.data);
    const saved = list.find((item) => item.key === "primary")?.value;
    if (saved) {
      configCell.set(saved);
    } else {
      const init = emptyConfig();
      await ConfigStore.put(ctx.data, "primary", init);
      configCell.set(init);
    }
  })();

  const model: PodcastR2Model = {
    sources: { config: configCell },

    async saveConfig(input: R2ConfigInput): Promise<R2BucketConfig> {
      const endpoint = input.endpoint.trim().replace(/\/+$/, "");
      const bucket = input.bucket.trim();
      const publicBaseUrl = input.publicBaseUrl.trim().replace(/\/+$/, "");
      if (endpoint && !/^https?:\/\//i.test(endpoint)) {
        throw refusal("接口地址须以 https:// 开头");
      }
      if (publicBaseUrl && !/^https?:\/\//i.test(publicBaseUrl)) {
        throw refusal("公开域名须以 https:// 开头");
      }
      const prev = configCell.getSnapshot();
      const next: R2BucketConfig = {
        endpoint: endpoint.slice(0, 500),
        region: input.region.trim().slice(0, 64) || "auto",
        bucket: bucket.slice(0, 128) || "podcast",
        accessKeyId: input.accessKeyId.trim().slice(0, 200),
        secretAccessKey: input.secretAccessKey.trim().slice(0, 300),
        publicBaseUrl: publicBaseUrl.slice(0, 500),
        encryptVault: input.encryptVault,
        vaultKeyHex: prev.vaultKeyHex.length === 64 ? prev.vaultKeyHex : freshVaultKey(),
        ...(prev.lastSyncedAt !== undefined ? { lastSyncedAt: prev.lastSyncedAt } : {}),
      };
      await ConfigStore.put(ctx.data, "primary", next);
      configCell.set(next);
      return next;
    },

    async markSynced(): Promise<void> {
      const prev = configCell.getSnapshot();
      const next: R2BucketConfig = { ...prev, lastSyncedAt: ctx.clock.now() };
      await ConfigStore.put(ctx.data, "primary", next);
      configCell.set(next);
    },

    async rotateVaultKey(): Promise<string> {
      const prev = configCell.getSnapshot();
      const vaultKeyHex = freshVaultKey();
      const next: R2BucketConfig = { ...prev, vaultKeyHex };
      await ConfigStore.put(ctx.data, "primary", next);
      configCell.set(next);
      return vaultKeyHex;
    },
  };

  ctx.views.show("podcast-r2", model);
}
