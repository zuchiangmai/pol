import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.podcast-r2": PodcastR2Model;
  }
}

export interface R2BucketConfig {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBaseUrl: string;
  readonly encryptVault: boolean;
  readonly vaultKeyHex: string;
  readonly lastSyncedAt?: number;
}

export interface R2ConfigInput {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBaseUrl: string;
  readonly encryptVault: boolean;
}

export interface PodcastR2Model {
  readonly sources: {
    readonly config: Source<R2BucketConfig>;
  };
  saveConfig(input: R2ConfigInput): Promise<R2BucketConfig>;
  markSynced(): Promise<void>;
  rotateVaultKey(): Promise<string>;
}
