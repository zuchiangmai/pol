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
  return t("{name} 暂不支持原生短视频直发，请取消勾选 {name} 后再发布", { name: PLATFORM_LABEL[platform] });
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
      message: t("{name} 仅支持 MP4 或 MOV（H.264/AAC）短视频，当前格式为 {fmt}", {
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
      message: t("{name} 短视频体积超出 50 MB 上限（当前 {mb} MB）", { name, mb }),
    });
  }

  if (video.durationMs !== undefined && video.durationMs > 0) {
    const dur = formatVideoDuration(video.durationMs);
    if (platform === "x") {
      if (video.durationMs < 500 || video.durationMs > 140_000) {
        issues.push({
          platform,
          code: "duration",
          message: t("X 短视频时长上限为 2 分 20 秒（140 秒），当前为 {dur}", { dur }),
        });
      }
    } else if (platform === "ins") {
      if (video.durationMs < 3_000) {
        issues.push({
          platform,
          code: "duration",
          message: t("Instagram Reels 短视频时长至少 3 秒（当前 {dur}）", { dur }),
        });
      } else if (video.durationMs > 900_000) {
        issues.push({
          platform,
          code: "duration",
          message: t("Instagram Reels 短视频时长上限为 15 分钟（当前 {dur}）", { dur }),
        });
      }
    } else if (video.durationMs < 1_000 || video.durationMs > 1_200_000) {
      issues.push({
        platform,
        code: "duration",
        message: t("Facebook 公共主页短视频时长需在 1 秒至 20 分钟之间（当前 {dur}）", { dur }),
      });
    }
  }

  if (video.width !== undefined && video.height !== undefined && video.width > 0 && video.height > 0) {
    const ratio = video.width / video.height;
    if (platform === "x" && (ratio < 1 / 3 || ratio > 3)) {
      issues.push({
        platform,
        code: "aspect",
        message: t("X 视频宽高比需在 1:3 至 3:1 之间（当前 {w}×{h}）", { w: video.width, h: video.height }),
      });
    } else if (platform === "ins" && (ratio < 0.4 || ratio > 1.95)) {
      issues.push({
        platform,
        code: "aspect",
        message: t("Instagram Reels 视频宽高比需在 9:16 至 1.91:1 之间（当前 {w}×{h}）", {
          w: video.width,
          h: video.height,
        }),
      });
    } else if (platform === "fb" && (ratio < 0.45 || ratio > 2.05)) {
      issues.push({
        platform,
        code: "aspect",
        message: t("Facebook 视频宽高比需在 9:16 至 16:9 之间（当前 {w}×{h}）", { w: video.width, h: video.height }),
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
          message: t("第 {n} 段在 X 仅支持单段短视频，不能与图片或其他视频混排", { n: idx + 1 }),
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
          ? t("Instagram Reels 每次仅支持发布 1 段短视频，不支持图文混排或多段视频")
          : t("Facebook 公共主页每次仅支持直发 1 段短视频，不支持图文混排或多段视频"),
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
