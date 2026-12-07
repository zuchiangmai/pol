import type { Source } from "@pol/app-kit";
import type { PodcastR2Commands } from "./commands.ts";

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

export interface R2PushStatus {
  readonly busy: boolean;
  readonly step: string;
}

interface R2TransportInit {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: ArrayBuffer;
}

interface R2TransportResponse {
  readonly ok: boolean;
  readonly status: number;
}

export type R2Transport = (url: string, init?: R2TransportInit) => Promise<R2TransportResponse>;

export interface R2PushInput {
  readonly draftId?: string;
  readonly title?: string;
  readonly episodeNumber?: number;
  readonly audioBytes?: Uint8Array;
  readonly audioMime?: string;
  readonly durationSec?: number;
  readonly feedXml?: string;
  readonly chaptersJson?: string;
  readonly transcriptVtt?: string;
  readonly dryRun?: boolean;
}

export interface R2PushOutput {
  readonly feedUrl: string;
  readonly audioUrl: string;
  readonly encryptedTracks: number;
  readonly uploaded: boolean;
  readonly objectKeys: readonly string[];
}

export interface PodcastR2Model {
  readonly sources: {
    readonly config: Source<R2BucketConfig>;
    readonly status: Source<R2PushStatus>;
  };
  readonly commands: PodcastR2Commands;
  saveConfig(input: R2ConfigInput): Promise<R2BucketConfig>;
  markSynced(): Promise<void>;
  rotateVaultKey(): Promise<string>;
  push(input?: R2PushInput): Promise<R2PushOutput>;
  attachTransport(transport: R2Transport | undefined): () => void;
}
