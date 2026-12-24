import { createHash } from "node:crypto";
import type { RecapSource } from "@pol/app-kit";
import { formatClock } from "@pol/svc-kit/archive-materials";
import { Cid, RAW } from "@pol/zu";
import type { TranscribeHostAudioResult } from "./deck-audio.ts";
import { inputTransfer } from "./recap-deck.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";

export function canClip(source: RecapSource) {
  return !!(source.durationMs && source.recordingParts?.length);
}

export function recapWindow(source: RecapSource | undefined, input: Record<string, unknown>) {
  const { startMs, endMs, clipOnly } = input;
  if (startMs === undefined && endMs === undefined && clipOnly === undefined) return;
  const parts = source?.recordingParts;
  const duration = source?.durationMs;
  if (
    !duration ||
    !parts?.length ||
    input.path !== undefined ||
    input.cid !== undefined ||
    input.transcriptText !== undefined ||
    input.mime !== undefined
  )
    throw new Error("Clip only the current Recap recording, without a path, CID, MIME or transcript override.");
  if (
    typeof startMs !== "number" ||
    typeof endMs !== "number" ||
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < 0 ||
    endMs <= startMs ||
    endMs > duration ||
    endMs - startMs > 60000 ||
    (clipOnly !== undefined && typeof clipOnly !== "boolean")
  )
    throw new Error("Use absolute startMs and endMs within this recording, up to 60 seconds per clip.");
  const cuts = parts.flatMap(({ cid, offset }, index) => {
    const next = parts[index + 1]?.offset ?? duration;
    if (!Number.isSafeInteger(offset) || offset < 0 || next <= offset || next > duration) throw new Error("Invalid audio part timing.");
    const start = Math.max(offset, startMs);
    const end = Math.min(next, endMs);
    return end > start ? [{ cid, skip: start - offset, length: end - start }] : [];
  });
  if (cuts.reduce((n, c) => n + c.length, 0) !== endMs - startMs) throw new Error("Incomplete audio coverage for this clip.");
  return { startMs, endMs, cuts, clipOnly: clipOnly === true };
}

type Window = NonNullable<ReturnType<typeof recapWindow>>;

export async function cutRecapAudio(
  window: Window,
  sandbox: SandboxBackend,
  sessionId: string,
  read: (cid: string) => Promise<Uint8Array | undefined>,
  timeoutMs: number,
  signal: AbortSignal,
  allowNet?: boolean,
) {
  if (!sandbox.stageFiles) throw new Error("This computer cannot stage audio clips.");
  const inputs = new Map<string, SandboxStagedFile>();
  const slices = [];
  let size = 0;
  for (const { cid, skip, length } of window.cuts) {
    signal.throwIfAborted();
    let file = inputs.get(cid);
    if (!file) {
      const bytes = await read(cid);
      if (!bytes || Cid.of(RAW, bytes).toString() !== cid) throw new Error("Missing or changed original recording.");
      size += bytes.byteLength;
      if (size > 48 * 1024 * 1024) throw new Error("The source material exceeds the audio transfer limit.");
      const digest = createHash("sha256").update(bytes).digest("hex");
      file = { path: `inputs/audio-${digest}.bin`, bytes };
      inputs.set(cid, file);
    }
    slices.push({ path: file.path, skip, length });
  }
  const batch = inputTransfer([...inputs.values()], timeoutMs, true);
  await sandbox.stageFiles(sessionId, batch.files, batch.timeoutMs, signal, allowNet);
  const result = await sandbox.exec({
    sessionId,
    cwd: "/workspace",
    language: "py",
    signal,
    timeoutMs,
    ...(allowNet === false ? { allowNet } : {}),
    maxOutputBytes: Math.ceil(((window.endMs - window.startMs) * 32 * 4) / 3) + 4096,
    code: `import base64, hashlib, io, pathlib, subprocess, wave
CODEC_TOLERANCE_BYTES = 250 * 32
out = io.BytesIO()
with wave.open(out,"wb") as wav:
    wav.setparams((1,2,16000,0,"NONE",""))
    for cut in ${JSON.stringify(slices)}:
        path = pathlib.Path(cut["path"])
        if not path.resolve().is_relative_to(pathlib.Path.cwd()) or hashlib.sha256(path.read_bytes()).hexdigest() != path.stem[6:]:
            raise ValueError("Recording changed")
        cmd = ["ffmpeg","-nostdin","-v","error","-protocol_whitelist","file",
               "-format_whitelist","mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,mp3,wav,aac,flac",
               "-ss",str(cut["skip"]/1000),"-i",str(path),"-t",str(cut["length"]/1000),
               "-map","0:a:0","-ac","1","-ar","16000","-f","s16le","pipe:1"]
        pcm = subprocess.run(cmd, check=True, stdout=subprocess.PIPE).stdout
        expected = cut["length"] * 32
        if len(pcm) == 0 or abs(len(pcm) - expected) > CODEC_TOLERANCE_BYTES:
            raise ValueError("Incomplete audio")
        if len(pcm) < expected:
            pcm += b"\\x00" * (expected - len(pcm))
        elif len(pcm) > expected:
            pcm = pcm[:expected]
        wav.writeframes(pcm)
print(base64.b64encode(out.getvalue()).decode())`,
  });
  signal.throwIfAborted();
  const bytes = Buffer.from(result.stdout.trim(), "base64");
  if (
    result.timedOut ||
    result.exitCode !== 0 ||
    bytes.length !== 44 + (window.endMs - window.startMs) * 32 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WAVE"
  )
    throw new Error("Cannot cut a complete clip from the original recording. Leave this passage unverified.");
  const path = `work/clips/${window.startMs}-${window.endMs}.wav`;
  await sandbox.stageFiles(sessionId, [{ path, bytes }], timeoutMs, signal, allowNet);
  return { path, bytes };
}

const CLIP_EDGE_TOLERANCE_MS = 500;

export function clipTranscript(window: Window, res: TranscribeHostAudioResult) {
  const segments = res.segments.map((line) => {
    const startMs = window.startMs + line.startMs;
    const rawEndMs = window.startMs + line.endMs;
    if (startMs < window.startMs || startMs >= window.endMs || rawEndMs <= startMs || rawEndMs > window.endMs + CLIP_EDGE_TOLERANCE_MS)
      throw new Error("Speech timings outside the selected clip.");
    const endMs = Math.min(rawEndMs, window.endMs);
    return { ...line, startMs, endMs, timeLabel: formatClock(startMs) };
  });
  return { source: res.source, segments, text: segments.map((s) => s.text).join(" "), segmentCount: segments.length };
}
