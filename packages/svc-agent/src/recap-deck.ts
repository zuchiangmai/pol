import { createHash } from "node:crypto";
import { s } from "@pol/app-kit";
import type { HostAttachmentStore } from "./deck-audio.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";

export function recapTransferTimeout(bytes: number, timeoutMs: number): number {
  return Math.min(600_000, timeoutMs + Math.ceil(bytes / 131_072) * 1000);
}

export function inputTransfer(files: readonly SandboxStagedFile[], timeoutMs: number, recap: boolean) {
  if (!recap) return { files, timeoutMs };
  const bytes = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  return {
    files: files.map((file) => (file.path.startsWith("inputs/") ? { ...file, reuseIfUnchanged: true } : file)),
    timeoutMs: recapTransferTimeout(bytes, timeoutMs),
  };
}

const manifest = s.object({
  source: s.string(64),
  pages: s.array(s.object({ digest: s.string(64), text: s.string(4096) }), 2000),
});

export interface RecapDeck {
  readonly pages: readonly { readonly digest: string; readonly text: string }[];
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function prepareRecapDeck(
  sandbox: Pick<SandboxBackend, "exec">,
  job: string,
  files: HostAttachmentStore,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<RecapDeck> {
  const session = files.readFile(job, "inputs/session.json");
  const file = session && JSON.parse(new TextDecoder().decode(session)).deckPath;
  if (file !== "/workspace/inputs/deck.pdf" && file !== "/workspace/inputs/deck.pptx") throw new Error("Missing event deck.");
  const bytes = files.readFile(job, file.slice("/workspace/".length));
  if (!bytes) throw new Error("Missing presentation attachment.");
  const result = await sandbox.exec({
    language: "py",
    sessionId: job,
    cwd: "/workspace",
    allowNet: false,
    timeoutMs,
    signal,
    maxOutputBytes: 2_000_000,
    code: `import hashlib, json, pathlib, subprocess
source = pathlib.Path("${file}")
target = pathlib.Path("work/deck")
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
original = sha(source)
subprocess.run(["pol-media-prep", "deck", str(source), "--out", str(target), "--dpi", "150"], check=True, stdout=subprocess.DEVNULL)
data = json.loads((target / "deck-manifest.json").read_text())
pages = []
if not data["ok"] or not 0 < len(data["slides"]) == data["pages"] <= 2000:
    raise ValueError("Incomplete presentation")
for n, page in enumerate(data["slides"], 1):
    image = target / f"slide-{n:0{max(3,len(str(data['pages'])))}d}.png"
    if page["slide"] != n or image.resolve() != pathlib.Path(page["imagePath"]) or not image.stat().st_size:
        raise ValueError("Missing rendered page")
    pages.append({"digest": sha(image), "text": (page.get("text") or page.get("title") or "")[:2000]})
print(json.dumps({"source": original, "pages": pages}, ensure_ascii=False))`,
  });
  signal.throwIfAborted();
  if (result.timedOut || result.exitCode !== 0) throw new Error("Could not render the presentation for verification.");
  const rendered: unknown = JSON.parse(result.stdout);
  if (!manifest.is(rendered) || !rendered.pages.length || rendered.source !== digest(bytes))
    throw new Error("Rendered pages do not match the supplied event deck.");
  return rendered;
}

export function checkSlide(deck: RecapDeck | undefined, path: string, bytes: Uint8Array) {
  const match = /^work\/deck\/slide-(\d{3,4})\.png$/.exec(path);
  const page = match && deck?.pages[Number(match[1]) - 1];
  if (!page || page.digest !== digest(bytes)) throw new Error("Use the unchanged PNG from the matching rendered slide.");
  return Number(match[1]);
}
