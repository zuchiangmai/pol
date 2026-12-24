import { createHash } from "node:crypto";
import { s } from "@pol/app-kit";
import { shellQuote } from "rakazo-computer";
import type { HostAttachmentStore } from "./deck-audio.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";
import { transferTimeout } from "./workspace-transfer.ts";

export function recapWorkspace(backend: SandboxBackend, sessionId: string, directory: string): SandboxBackend {
  if (!/^bots\/\.task-ag_[a-f0-9]{16}$/.test(directory)) throw new Error("Invalid writing workspace.");
  const root = `/workspace/${directory}`;
  return {
    name: backend.name,
    ...(backend.openOfflineEnv ? { openExecutionEnv: (options) => backend.openOfflineEnv!({ ...options, sessionId }, root) } : {}),
    exec({ language, code, cwd = "/workspace", env, timeoutMs, maxOutputBytes, signal }) {
      const command = language === "js" ? ["node", "--input-type=module", "-e"] : language === "py" ? ["python3", "-c"] : ["sh", "-c"];
      const args = [root, cwd, "env", "--", ...Object.entries(env ?? {}).map(([key, value]) => `${key}=${value}`), ...command, code];
      return backend.exec({
        language: "sh",
        sessionId,
        cwd: root,
        code: `exec /usr/local/bin/pol-offline ${args.map(shellQuote).join(" ")}`,
        timeoutMs,
        ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
        ...(signal ? { signal } : {}),
      });
    },
    async stageFiles(_, files, timeout, signal) {
      if (!backend.stageFiles) throw new Error("The writing workspace is unavailable.");
      return backend.stageFiles(
        sessionId,
        files.map(({ path, bytes, filePath, size, sha256, reuseIfUnchanged }) => {
          if (path.startsWith("/") || path.split("/").includes("..")) throw new Error("Invalid writing path.");
          return {
            path: `${directory}/${path}`,
            bytes,
            ...(filePath !== undefined ? { filePath } : {}),
            ...(size !== undefined ? { size } : {}),
            ...(sha256 !== undefined ? { sha256 } : {}),
            ...(reuseIfUnchanged ? { reuseIfUnchanged } : {}),
          };
        }),
        timeout,
        signal,
      );
    },
  };
}

export function inputTransfer(files: readonly SandboxStagedFile[], timeoutMs: number, recap: boolean) {
  const bytes = files.reduce((sum, file) => sum + (file.size ?? file.bytes.byteLength), 0);
  if (!recap) {
    return {
      files,
      timeoutMs: files.some((file) => file.filePath !== undefined) ? transferTimeout(bytes, timeoutMs) : timeoutMs,
    };
  }
  return {
    files: files.map((file) =>
      /^(?:bots\/\.task-ag_[a-f0-9]{16}\/)?inputs\//.test(file.path) ? { ...file, reuseIfUnchanged: true } : file,
    ),
    timeoutMs: transferTimeout(bytes, timeoutMs),
  };
}

const maxManifestBytes = 2_000_000;
const maxTitleBytes = 192 * 1024;
const manifest = s.object({
  source: s.string(64),
  pages: s.array(s.object({ digest: s.string(64), text: s.string(4096) }), 2000),
  titlePage: s.optional(s.object({ original: s.string(64), digest: s.string(64), jpeg: s.text((maxTitleBytes / 3) * 4) })),
});

export interface RecapDeck {
  readonly pages: readonly { readonly digest: string; readonly text: string }[];
  readonly titlePage?: Uint8Array;
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function prepareRecapDeck(
  sandbox: Pick<SandboxBackend, "exec">,
  job: string,
  files: HostAttachmentStore,
  signal: AbortSignal,
  timeoutMs: number,
  vision = false,
): Promise<RecapDeck> {
  const session = files.readFile(job, "inputs/session.json");
  const file = session && JSON.parse(new TextDecoder().decode(session)).deckPath;
  if (file !== "/workspace/inputs/deck.pdf" && file !== "/workspace/inputs/deck.pptx") throw new Error("Missing event deck.");
  const bytes = files.readFile(job, file.slice("/workspace/".length));
  if (!bytes) throw new Error("Missing presentation attachment.");
  const expected = digest(bytes);
  const result = await sandbox.exec({
    language: "py",
    sessionId: job,
    cwd: "/workspace",
    allowNet: false,
    detached: true,
    timeoutMs,
    signal,
    maxOutputBytes: maxManifestBytes,
    code: `import base64, hashlib, json, pathlib, subprocess
source = pathlib.Path("${file}")
target = pathlib.Path("work/deck")
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
original = sha(source)
if original != "${expected}":
    raise ValueError("Unexpected deck")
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
result = {"source": original, "pages": pages}
output = json.dumps(result, ensure_ascii=False)
if ${vision ? "True" : "False"} and not pages[0]["text"].strip():
    first = pathlib.Path(data["slides"][0]["imagePath"]).read_bytes()
    original_page = hashlib.sha256(first).hexdigest()
    if original_page != pages[0]["digest"]:
        raise ValueError("Changed title page")
    try:
        preview = subprocess.run(["pol-py", "-I", "-c", """
import io, sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=["PNG"]) as image:
    image.thumbnail((1200, 1200))
    image.convert("RGB").save(sys.stdout.buffer, format="JPEG", quality=85)
"""], input=first, stdout=subprocess.PIPE, check=True, timeout=5).stdout
        if 0 < len(preview) <= ${maxTitleBytes}:
            result["titlePage"] = {"original": original_page, "digest": hashlib.sha256(preview).hexdigest(), "jpeg": base64.b64encode(preview).decode("ascii")}
            with_preview = json.dumps(result, ensure_ascii=False)
            if len(with_preview.encode()) < ${maxManifestBytes}:
                output = with_preview
    except (OSError, subprocess.SubprocessError):
        pass
print(output)`,
  });
  signal.throwIfAborted();
  if (result.timedOut || result.exitCode !== 0) throw new Error("Could not render the presentation for verification.");
  const rendered: unknown = JSON.parse(result.stdout);
  if (!manifest.is(rendered) || !rendered.pages.length || rendered.source !== expected)
    throw new Error("Rendered pages do not match the supplied event deck.");
  const { pages, titlePage } = rendered;
  if (vision && titlePage && !pages[0]?.text.trim() && titlePage.original === pages[0]?.digest) {
    const jpeg = Buffer.from(titlePage.jpeg, "base64");
    if (
      jpeg[0] === 0xff &&
      jpeg[1] === 0xd8 &&
      jpeg.at(-2) === 0xff &&
      jpeg.at(-1) === 0xd9 &&
      jpeg.toString("base64") === titlePage.jpeg &&
      digest(jpeg) === titlePage.digest
    )
      return { pages, titlePage: jpeg };
  }
  return { pages };
}

export function checkSlide(deck: RecapDeck | undefined, path: string, bytes: Uint8Array) {
  const match = /^work\/deck\/slide-(\d{3,4})\.png$/.exec(path);
  const page = match && deck?.pages[Number(match[1]) - 1];
  if (!page || page.digest !== digest(bytes)) throw new Error("Use the unchanged PNG from the matching rendered slide.");
  return Number(match[1]);
}
