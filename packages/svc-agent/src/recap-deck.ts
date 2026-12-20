import { createHash } from "node:crypto";
import { s } from "@pol/app-kit";
import { shellQuote } from "rakazo-computer";
import type { HostAttachmentStore } from "./deck-audio.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";

export function recapWorkspace(backend: SandboxBackend, sessionId: string, directory: string): SandboxBackend {
  if (!/^bots\/\.task-ag_[a-f0-9]{16}$/.test(directory)) throw new Error("Invalid writing workspace.");
  const root = `/workspace/${directory}`;
  return {
    name: backend.name,
    exec({ language, code, cwd = "/workspace", env, timeoutMs, maxOutputBytes, signal }) {
      const command = language === "js" ? ["node", "--input-type=module", "-e"] : language === "py" ? ["python3", "-c"] : ["sh", "-c"];
      const bind = [
        "/usr/bin/bwrap --unshare-all --die-with-parent --new-session --clearenv",
        "--ro-bind /usr /usr --ro-bind /etc /etc --ro-bind /opt /opt",
        "--symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64",
        "--proc /proc --dev /dev --tmpfs /tmp --bind . /workspace",
        "--setenv HOME /tmp --setenv PATH /usr/local/bin:/usr/bin:/bin",
      ].join(" ");
      const args = [
        "--chdir",
        cwd,
        ...Object.entries(env ?? {}).flatMap(([key, value]) => ["--setenv", key, value]),
        "--",
        ...command,
        code,
      ];
      return backend.exec({
        language: "sh",
        sessionId,
        cwd: root,
        code: `test "$(pwd -P)" = ${shellQuote(root)} && exec ${bind} ${args.map(shellQuote).join(" ")}`,
        timeoutMs,
        ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
        ...(signal ? { signal } : {}),
      });
    },
    async stageFiles(_, files, timeout, signal) {
      if (!backend.stageFiles) throw new Error("The writing workspace is unavailable.");
      return backend.stageFiles(
        sessionId,
        files.map(({ path, bytes, reuseIfUnchanged }) => {
          if (path.startsWith("/") || path.split("/").includes("..")) throw new Error("Invalid writing path.");
          return { path: directory + "/" + path, bytes, ...(reuseIfUnchanged ? { reuseIfUnchanged } : {}) };
        }),
        timeout,
        signal,
      );
    },
  };
}

export function inputTransfer(files: readonly SandboxStagedFile[], timeoutMs: number, recap: boolean) {
  if (!recap) return { files, timeoutMs };
  const bytes = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  return {
    files: files.map((file) => (file.path.startsWith("inputs/") ? { ...file, reuseIfUnchanged: true } : file)),
    timeoutMs: Math.min(600_000, timeoutMs + Math.ceil(bytes / 131_072) * 1000),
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
