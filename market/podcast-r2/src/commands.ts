import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
import type { R2BucketConfig, R2ConfigInput, R2PushInput, R2PushOutput } from "./model.ts";

interface R2StatusOutput {
  readonly configured: boolean;
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly publicBaseUrl: string;
  readonly feedUrl: string;
  readonly encryptVault: boolean;
  readonly hasAccessKey: boolean;
  readonly hasSecretKey: boolean;
  readonly vaultKeyFingerprint: string;
  readonly lastSyncedAt?: number;
  readonly podcastConnected: boolean;
  readonly draftCount: number;
}

interface PodcastR2CommandOps {
  readConfig(): Promise<R2BucketConfig>;
  podcastSummary(signal?: AbortSignal, wait?: boolean): Promise<{ readonly connected: boolean; readonly draftCount: number }>;
  saveConfig(input: R2ConfigInput): Promise<R2BucketConfig>;
  markSynced(): Promise<number>;
  rotateVaultKey(): Promise<string>;
  push(input: R2PushInput, signal?: AbortSignal): Promise<R2PushOutput>;
}

interface PodcastR2CommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly configure: {
    readonly endpoint: string;
    readonly region?: string;
    readonly bucket?: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly publicBaseUrl: string;
    readonly encryptVault?: boolean;
  };
  readonly rotateVaultKey: Readonly<Record<string, never>>;
  readonly markSynced: Readonly<Record<string, never>>;
  readonly push: {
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
  };
}

interface PodcastR2CommandRet {
  readonly status: R2StatusOutput;
  readonly configure: R2StatusOutput;
  readonly rotateVaultKey: { readonly vaultKeyHex: string; readonly fingerprint: string };
  readonly markSynced: { readonly lastSyncedAt: number };
  readonly push: R2PushOutput;
}

const statusSchema = s.object({
  configured: s.boolean(),
  endpoint: s.string(),
  region: s.string(),
  bucket: s.string(),
  publicBaseUrl: s.string(),
  feedUrl: s.string(),
  encryptVault: s.boolean(),
  hasAccessKey: s.boolean(),
  hasSecretKey: s.boolean(),
  vaultKeyFingerprint: s.string(),
  lastSyncedAt: s.optional(s.int()),
  podcastConnected: s.boolean(),
  draftCount: s.int(),
});

function fingerprintOf(hex: string): string {
  return hex.length >= 20 ? `${hex.slice(0, 12)}…${hex.slice(-8)}` : hex;
}

function summarizeStatus(cfg: R2BucketConfig, pod: { readonly connected: boolean; readonly draftCount: number }): R2StatusOutput {
  const configured = Boolean(cfg.endpoint && cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey && cfg.publicBaseUrl);
  const feedUrl = cfg.publicBaseUrl ? `${cfg.publicBaseUrl.replace(/\/+$/, "")}/feed.xml` : "";
  return {
    configured,
    endpoint: cfg.endpoint,
    region: cfg.region,
    bucket: cfg.bucket,
    publicBaseUrl: cfg.publicBaseUrl,
    feedUrl,
    encryptVault: cfg.encryptVault,
    hasAccessKey: cfg.accessKeyId.length > 0,
    hasSecretKey: cfg.secretAccessKey.length > 0,
    vaultKeyFingerprint: fingerprintOf(cfg.vaultKeyHex),
    ...(cfg.lastSyncedAt !== undefined ? { lastSyncedAt: cfg.lastSyncedAt } : {}),
    podcastConnected: pod.connected,
    draftCount: pod.draftCount,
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

export function podcastR2Commands(ops: PodcastR2CommandOps) {
  return defineCommands<PodcastR2CommandArgs, PodcastR2CommandRet>({
    status: {
      doc: "Read local S3 or Cloudflare R2 hosting configuration and podcast draft readiness.",
      effect: "read",
      args: s.object({}),
      ret: statusSchema,
      async run(_args, env) {
        try {
          const [cfg, pod] = await Promise.all([ops.readConfig(), ops.podcastSummary(env?.signal)]);
          return { ok: true, data: summarizeStatus(cfg, pod) };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast-r2.status.");
        }
      },
    },
    configure: {
      doc: "Save S3 or Cloudflare R2 endpoint, bucket credentials, public URL, and vault encryption setting.",
      effect: "write",
      args: s.object({
        endpoint: s.doc(s.string(500), "S3/R2 endpoint URL starting with https://"),
        region: s.optional(s.doc(s.string(64), "Bucket region (default auto)")),
        bucket: s.optional(s.doc(s.string(128), "Bucket name (default podcast)")),
        accessKeyId: s.doc(s.string(200), "S3 access key ID"),
        secretAccessKey: s.doc(s.string(300), "S3 secret access key"),
        publicBaseUrl: s.doc(s.string(500), "Public HTTPS base URL serving feed.xml and episodes"),
        encryptVault: s.optional(s.doc(s.boolean(), "Encrypt multitrack stems with AES-256-GCM before upload")),
      }),
      ret: statusSchema,
      errs: {
        invalid: "Enter an endpoint URL that starts with https://.",
      },
      async run(args, env) {
        const endpoint = args.endpoint.trim().replace(/\/+$/, "");
        const publicBaseUrl = args.publicBaseUrl.trim().replace(/\/+$/, "");
        if (endpoint && !/^https?:\/\//i.test(endpoint)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "endpoint",
              retryable: false,
              messageKey: "Enter an endpoint URL that starts with https://.",
              nextStep: "Pass an https:// S3 or Cloudflare R2 endpoint URL.",
            },
          };
        }
        if (publicBaseUrl && !/^https?:\/\//i.test(publicBaseUrl)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "publicBaseUrl",
              retryable: false,
              messageKey: "Enter a public URL that starts with https://.",
              nextStep: "Pass an https:// public base URL for your podcast feed.",
            },
          };
        }
        try {
          const prev = await ops.readConfig();
          const saved = await ops.saveConfig({
            endpoint,
            region: args.region ?? prev.region,
            bucket: args.bucket ?? prev.bucket,
            accessKeyId: args.accessKeyId,
            secretAccessKey: args.secretAccessKey,
            publicBaseUrl,
            encryptVault: args.encryptVault ?? prev.encryptVault,
          });
          return { ok: true, data: summarizeStatus(saved, await ops.podcastSummary(env?.signal, false)) };
        } catch (err) {
          return fail(err, "Check R2 endpoint and credential fields, then retry podcast-r2.configure.", { code: "invalid" });
        }
      },
    },
    rotateVaultKey: {
      doc: "Replace the 256-bit AES-GCM vault encryption key used for raw track backups.",
      effect: "write",
      confirm: true,
      args: s.object({}),
      ret: s.object({
        vaultKeyHex: s.string(),
        fingerprint: s.string(),
      }),
      async run() {
        try {
          const vaultKeyHex = await ops.rotateVaultKey();
          return { ok: true, data: { vaultKeyHex, fingerprint: fingerprintOf(vaultKeyHex) } };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast-r2.rotateVaultKey.");
        }
      },
    },
    markSynced: {
      doc: "Record the current device clock timestamp as the latest R2 feed sync time.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ lastSyncedAt: s.int() }),
      async run() {
        try {
          const lastSyncedAt = await ops.markSynced();
          return { ok: true, data: { lastSyncedAt } };
        } catch (err) {
          return fail(err, "Check local device storage and retry podcast-r2.markSynced.");
        }
      },
    },
    push: {
      doc: "Compile, sign, optionally encrypt multitrack stems, and upload a podcast episode and RSS feed to S3 or Cloudflare R2.",
      effect: "write",
      args: s.object({
        draftId: s.optional(s.doc(s.string(128), "Podcast draft short code or ID from domain.podcast")),
        title: s.optional(s.doc(s.string(120), "Episode title override")),
        episodeNumber: s.optional(s.doc(s.int(), "Episode number override")),
        audioBytes: s.optional(s.doc(s.bytes(256 * 1024 * 1024), "Master audio bytes (uses draft lastExport when omitted)")),
        audioMime: s.optional(s.doc(s.string(80), "Master audio MIME type")),
        durationSec: s.optional(s.doc(s.int(), "Master audio duration in seconds")),
        feedXml: s.optional(s.doc(s.string(500_000), "Optional precompiled RSS XML")),
        chaptersJson: s.optional(s.doc(s.string(200_000), "Optional precompiled chapters JSON")),
        transcriptVtt: s.optional(s.doc(s.string(500_000), "Optional precompiled WebVTT captions")),
        dryRun: s.optional(s.doc(s.boolean(), "Sign and encrypt locally without issuing HTTP requests")),
      }),
      ret: s.object({
        feedUrl: s.string(),
        audioUrl: s.string(),
        encryptedTracks: s.int(),
        uploaded: s.boolean(),
        objectKeys: s.array(s.string()),
      }),
      errs: {
        invalid: "Fill in all R2 or S3 settings first.",
        not_found: "Choose or create an episode first.",
        unavailable: "No HTTP transport is attached for R2 uploads.",
      },
      async run(args, env) {
        try {
          const result = await ops.push(args, env?.signal);
          return { ok: true, data: result };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          const word = typeof err === "object" && err !== null && "word" in err ? String(err.word) : "";
          const code: ActionErrorCode | undefined =
            word === "none"
              ? "unavailable"
              : msg.includes("Choose or create an episode")
                ? "not_found"
                : msg.includes("Fill in all R2") || msg.includes("Couldn’t create the feed")
                  ? "invalid"
                  : undefined;
          return fail(
            err,
            code === "not_found"
              ? "Run podcast.list to inspect draft IDs, or pass --audio-bytes."
              : code === "invalid"
                ? "Run podcast-r2.configure and ensure episode audio is exported before pushing."
                : "Pass --dry-run to sign locally, or run with an HTTP transport attached.",
            code ? { code } : undefined,
          );
        }
      },
    },
  });
}

export type PodcastR2Commands = ReturnType<typeof podcastR2Commands>;
