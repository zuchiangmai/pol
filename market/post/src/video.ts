import type { MediaAttachment, PostDraft, SocialPlatform } from "./model.ts";
import { isVideoMime } from "./model.ts";

/** Maximum image size allowed in social publishing uploads (5 MiB). */
export const MAX_POST_IMAGE_BYTES = 5 * 1024 * 1024;

/** Maximum short video size allowed in social publishing uploads (50 MiB). */
export const MAX_POST_VIDEO_BYTES = 50 * 1024 * 1024;

/** Chunk size used when staging large videos to `@pol/svc-social` (4 MiB). */
export const SOCIAL_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

const ALLOWED_VIDEO_MIMES: ReadonlySet<string> = new Set(["video/mp4", "video/quicktime"]);

const PLATFORM_LABEL: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

type VideoTranslate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

interface VideoSpecIssue {
  readonly platform: SocialPlatform;
  readonly code: "unsupported" | "format" | "size" | "duration" | "aspect" | "mixed";
  readonly message: string;
}

const defaultTranslate: VideoTranslate = (key, values) => {
  if (!values) return key;
  return key.replace(/\{(\w+)\}/g, (_, k: string) => (k in values ? String(values[k]) : `{${k}}`));
};

/** Formats a video duration in milliseconds as `M:SS` or `H:MM:SS`. */
export function formatVideoDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Whether `draft` includes at least one attached video. */
export function draftHasVideo(draft: Pick<PostDraft, "segments">): boolean {
  return draft.segments.some((s) => s.media.some((m) => isVideoMime(m.mime)));
}

/** Whether `platform` supports native direct short-video publishing through `@pol/svc-social`. */
export function platformSupportsVideo(platform: SocialPlatform): boolean {
  return platform === "x" || platform === "ins" || platform === "fb";
}

/** Explains why a platform cannot directly publish video, or `undefined` when supported. */
export function unsupportedVideoReason(platform: SocialPlatform, t: VideoTranslate = defaultTranslate): string | undefined {
  if (platformSupportsVideo(platform)) return undefined;
  return t("{name} does not support direct native video publishing yet. Uncheck {name} to publish.", { name: PLATFORM_LABEL[platform] });
}

function formatVideoMimeLabel(mime: string): string {
  const clean = (mime.split(";")[0] ?? "").trim().toLowerCase();
  if (clean === "video/mp4") return "MP4";
  if (clean === "video/quicktime") return "MOV";
  if (clean === "video/webm") return "WebM";
  const sub = clean.startsWith("video/") ? clean.slice(6).toUpperCase() : clean.toUpperCase();
  return sub || "UNKNOWN";
}

function checkSingleVideo(video: MediaAttachment, platform: "x" | "ins" | "fb", t: VideoTranslate): VideoSpecIssue[] {
  const issues: VideoSpecIssue[] = [];
  const name = PLATFORM_LABEL[platform];
  const cleanMime = (video.mime.split(";")[0] ?? "").trim().toLowerCase();

  if (!ALLOWED_VIDEO_MIMES.has(cleanMime)) {
    issues.push({
      platform,
      code: "format",
      message: t("{name} only supports MP4 or MOV (H.264/AAC) short videos (current format: {fmt})", {
        name,
        fmt: formatVideoMimeLabel(video.mime),
      }),
    });
  }

  if (video.size !== undefined && video.size > MAX_POST_VIDEO_BYTES) {
    const mb = (video.size / (1024 * 1024)).toFixed(1);
    issues.push({
      platform,
      code: "size",
      message: t("{name} short video exceeds the 50 MB limit ({mb} MB)", { name, mb }),
    });
  }

  if (video.durationMs !== undefined && video.durationMs > 0) {
    const dur = formatVideoDuration(video.durationMs);
    if (platform === "x") {
      if (video.durationMs < 500 || video.durationMs > 140_000) {
        issues.push({
          platform,
          code: "duration",
          message: t("X short videos can be up to 2:20 (140s); current duration is {dur}", { dur }),
        });
      }
    } else if (platform === "ins") {
      if (video.durationMs < 3_000) {
        issues.push({
          platform,
          code: "duration",
          message: t("Instagram Reels must be at least 3 seconds long (current: {dur})", { dur }),
        });
      } else if (video.durationMs > 900_000) {
        issues.push({
          platform,
          code: "duration",
          message: t("Instagram Reels can be up to 15 minutes long (current: {dur})", { dur }),
        });
      }
    } else if (video.durationMs < 1_000 || video.durationMs > 1_200_000) {
      issues.push({
        platform,
        code: "duration",
        message: t("Facebook Page short videos must be between 1 second and 20 minutes (current: {dur})", { dur }),
      });
    }
  }

  if (video.width !== undefined && video.height !== undefined && video.width > 0 && video.height > 0) {
    const ratio = video.width / video.height;
    if (platform === "x" && (ratio < 1 / 3 || ratio > 3)) {
      issues.push({
        platform,
        code: "aspect",
        message: t("X video aspect ratio must be between 1:3 and 3:1 (current: {w}×{h})", { w: video.width, h: video.height }),
      });
    } else if (platform === "ins" && (ratio < 0.4 || ratio > 1.95)) {
      issues.push({
        platform,
        code: "aspect",
        message: t("Instagram Reels video aspect ratio must be between 9:16 and 1.91:1 (current: {w}×{h})", {
          w: video.width,
          h: video.height,
        }),
      });
    } else if (platform === "fb" && (ratio < 0.45 || ratio > 2.05)) {
      issues.push({
        platform,
        code: "aspect",
        message: t("Facebook video aspect ratio must be between 9:16 and 16:9 (current: {w}×{h})", { w: video.width, h: video.height }),
      });
    }
  }

  return issues;
}

/** Validates a draft's video attachments against one target platform's specs before publishing. */
export function validateDraftVideoForPlatform(
  draft: Pick<PostDraft, "segments">,
  platform: SocialPlatform,
  t: VideoTranslate = defaultTranslate,
): readonly VideoSpecIssue[] {
  if (!draftHasVideo(draft)) return [];
  const unsupported = unsupportedVideoReason(platform, t);
  if (unsupported || (platform !== "x" && platform !== "ins" && platform !== "fb")) {
    return [{ platform, code: "unsupported", message: unsupported ?? "" }];
  }

  const issues: VideoSpecIssue[] = [];
  if (platform === "x") {
    draft.segments.forEach((seg, idx) => {
      const vids = seg.media.filter((m) => isVideoMime(m.mime));
      if (vids.length === 0) return;
      if (seg.media.length > 1) {
        issues.push({
          platform,
          code: "mixed",
          message: t("Segment {n} on X only supports a single short video and cannot be mixed with images or other videos", { n: idx + 1 }),
        });
      }
      for (const v of vids) issues.push(...checkSingleVideo(v, "x", t));
    });
    return issues;
  }

  const allMedia = draft.segments.flatMap((s) => s.media);
  const allVideos = allMedia.filter((m) => isVideoMime(m.mime));
  if (allMedia.length > 1) {
    issues.push({
      platform,
      code: "mixed",
      message:
        platform === "ins"
          ? t("Instagram Reels only supports 1 short video per post and cannot mix images or multiple videos")
          : t("Facebook Page only supports 1 short video per post and cannot mix images or multiple videos"),
    });
  }
  for (const v of allVideos) {
    issues.push(...checkSingleVideo(v, platform, t));
  }
  return issues;
}

/** Validates a draft's video attachments across `platforms` (defaults to unique platforms in `draft.targets`). */
export function validateDraftVideo(
  draft: Pick<PostDraft, "segments" | "targets">,
  platforms?: readonly SocialPlatform[],
  t: VideoTranslate = defaultTranslate,
): readonly VideoSpecIssue[] {
  if (!draftHasVideo(draft)) return [];
  const list = platforms ? [...new Set(platforms)] : [...new Set(draft.targets.map((tg) => tg.platform))];
  return list.flatMap((pl) => validateDraftVideoForPlatform(draft, pl, t));
}
