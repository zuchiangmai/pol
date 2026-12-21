import { ARCHIVE_TEXT_LIMIT } from "@pol/app-kit";

interface ZutalkTokenLike {
  readonly text: string;
  readonly startMs?: number;
  readonly speaker?: string;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function readToken(raw: unknown): ZutalkTokenLike | undefined {
  if (!isPlainRecord(raw) || typeof raw.text !== "string") return undefined;
  return {
    text: raw.text,
    ...(typeof raw.startMs === "number" && Number.isFinite(raw.startMs) ? { startMs: raw.startMs } : {}),
    ...(typeof raw.speaker === "string" && raw.speaker.trim() !== "" ? { speaker: raw.speaker.trim() } : {}),
  };
}

export function formatZutalkTokens(rawTokens: unknown, maxChars = ARCHIVE_TEXT_LIMIT): string {
  if (!Array.isArray(rawTokens) || rawTokens.length === 0) return "";
  const lines: string[] = [];
  let currentSpeaker: string | undefined;
  let currentStartMs: number | undefined;
  let currentText = "";

  const flush = () => {
    const clean = currentText.replace(/\s+/g, " ").trim();
    if (!clean) return;
    const prefix = [currentStartMs !== undefined ? `[${formatTimestamp(currentStartMs)}]` : "", currentSpeaker ? `${currentSpeaker}:` : ""]
      .filter(Boolean)
      .join(" ");
    lines.push(prefix ? `${prefix} ${clean}` : clean);
    currentText = "";
    currentStartMs = undefined;
  };

  for (const raw of rawTokens) {
    const token = readToken(raw);
    if (!token) continue;
    const gapSplit =
      currentStartMs !== undefined && token.startMs !== undefined && token.startMs - currentStartMs >= 30_000 && currentText.length >= 160;
    const speakerChanged = token.speaker !== undefined && currentSpeaker !== undefined && token.speaker !== currentSpeaker;
    if (currentText && (speakerChanged || gapSplit)) {
      flush();
    }
    if (currentStartMs === undefined && token.startMs !== undefined) currentStartMs = token.startMs;
    if (token.speaker !== undefined) currentSpeaker = token.speaker;
    currentText += token.text;
  }
  flush();

  const joined = lines.join("\n").trim();
  return joined.length <= maxChars ? joined : joined.slice(0, maxChars).trimEnd();
}

export function buildArchiveDemosHref(archiveId: string, title?: string): string {
  const params = new URLSearchParams();
  params.set("archive", archiveId);
  const cleanTitle = title?.trim();
  if (cleanTitle) params.set("title", cleanTitle.slice(0, 120));
  return `/demos?${params.toString()}`;
}
