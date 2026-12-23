import { type ActionOutcome, hashCommandInput, type Infer, s } from "@pol/app-kit";
import type { DemosCtx } from "./bus.ts";
import {
  type DemosAttachment,
  type DemosDeliverable,
  type DemosDraftRef,
  type DemosSnapshot,
  type DemosTaskDetail,
  isPlainRecord,
  parseBodyJson,
  previewDeliverable,
  resolveBotConnectedPlugins,
} from "./model.ts";

const MAX_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 19;
const SEAT_HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const fileSchema = s.object({ path: s.text(512), type: s.string(120), bytes: s.bytes(MAX_BYTES) });
export const studioFiles = s.object({
  draft: s.object({
    owner: s.string(),
    rev: s.int(),
    handle: s.optional(s.string()),
    files: s.array(fileSchema, MAX_FILES),
  }),
});
export const gardenPreview = s.object({ html: s.string(64 * 1024 * 1024), rev: s.int(), version: s.string() });
const gardenSeatItem = s.object({ cid: s.string(), name: s.string() });
export const gardenSeatsResult = s.object({ seats: s.array(gardenSeatItem), nextCursor: s.optional(s.string()) });
export const deployGardenResult = s.object({ handle: s.string(), cid: s.string(), issued: s.boolean() });
export const gardenRef = {
  job: s.doc(s.text(120), "Personal conversation containing the website"),
  deliverableId: s.doc(s.text(200), "Website delivery selected in this conversation"),
};
type StudioFile = Infer<typeof fileSchema>;
type Save = DemosDraftRef & { readonly expectedRev: number; readonly version: string };
type Deploy = DemosDraftRef & { readonly version: string; readonly seat: string; readonly name?: string };

export function isGardenSite(d: DemosDeliverable): boolean {
  return d.kind === "report" && parseBodyJson(d.body)?.garden === true;
}

export function hasGardenPreview(d: DemosDeliverable): boolean {
  if (isGardenSite(d)) return true;
  if (d.kind !== "plugin_actions") return false;
  const preview = previewDeliverable(d);
  return preview.kind === "plugin_actions" && preview.actions.some((act) => act.app === "garden" && act.command === "import");
}

function inferPreviewMime(path: string, explicit?: string): string {
  const clean = explicit?.trim();
  if (clean) return clean;
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  switch (ext) {
    case ".html":
      return "text/html";
    case ".css":
      return "text/css";
    case ".js":
    case ".mjs":
      return "text/javascript";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".avif":
      return "image/avif";
    case ".ico":
      return "image/x-icon";
    case ".woff2":
      return "font/woff2";
    case ".woff":
      return "font/woff";
    case ".ttf":
      return "font/ttf";
    case ".otf":
      return "font/otf";
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mp3":
      return "audio/mpeg";
    case ".ogg":
      return "audio/ogg";
    case ".wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

function escapeHtml(raw: string): string {
  return raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function renderMarkdownPreviewHtml(title: string, markdown: string): string {
  const heading = title ? `<h1>${escapeHtml(title)}</h1>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:32px 24px;font:16px/1.65 system-ui,-apple-system,sans-serif;color:#14202b;background:#f7f6f2}main{max-width:640px;margin:0 auto}h1{font-family:Georgia,serif;font-size:28px;line-height:1.25;margin:0 0 16px}pre{margin:0;font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body><main>${heading}<pre>${escapeHtml(markdown.trim())}</pre></main></body></html>`;
}

function sitePaths(paths: readonly string[]) {
  if (paths.length > MAX_FILES || paths.some((path) => path.length > 512 || /[\\?#%:\p{Cc}]/u.test(path))) return;
  const list = paths.map((path) => path.replace(/^\//, ""));
  const indexes = list.filter((path) => /(^|\/)index\.html$/.test(path));
  if (indexes.length !== 1 || !indexes[0]) return;
  const prefix = indexes[0].slice(0, -"index.html".length);
  if (list.some((path) => !path.startsWith(prefix) || path.split("/").some((part) => !part || part.startsWith(".")))) return;
  const normalized = list.map((path) => `/${path.slice(prefix.length)}`);
  if (
    new Set(normalized).size !== list.length ||
    normalized.some(
      (path) =>
        path !== "/index.html" && !/\.(?:avif|gif|ico|jpe?g|png|svg|webp|woff2?|ttf|otf|css|m?js|mp4|webm|mp3|ogg|wav)$/i.test(path),
    )
  )
    return;
  return normalized;
}

export function gardenBlobs(d: DemosDeliverable) {
  if (!isGardenSite(d) || d.blobs.some((b) => b.size <= 0) || d.blobs.reduce((n, b) => n + b.size, 0) > MAX_BYTES) return;
  const paths = sitePaths(d.blobs.map((b) => b.path));
  if (!paths) return;
  return d.blobs.map((blob, i) => ({ ...blob, path: paths[i] ?? "" }));
}

export function gardenAttachments(files: readonly (Omit<DemosAttachment, "name"> & { path: string })[]): DemosAttachment[] {
  const mapping: { name: string; path: string }[] = [];
  const attachments = files.map(({ path, ...attachment }, i) => {
    const filename = path
      .slice(path.lastIndexOf("/") + 1)
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .slice(-120);
    const direct = /^\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,120}$/.test(path);
    const name =
      path === "/index.html"
        ? "Selected-Garden.html"
        : direct && !/^\/(Selected-Garden\.|garden-file-)/i.test(path)
          ? path.slice(1)
          : `garden-file-${i}-${filename}`;
    mapping.push({ path, name });
    return { ...attachment, name };
  });
  attachments.push({ name: "Selected-Garden.json", mime: "application/json", text: JSON.stringify(mapping) });
  return attachments;
}

export interface GardenActions {
  gardenDraft(bot: string, seat?: string): Promise<ActionOutcome<Infer<typeof studioFiles>>>;
  previewGarden(ref: DemosDraftRef): Promise<ActionOutcome<Infer<typeof gardenPreview>>>;
  saveGarden(input: Save): Promise<ActionOutcome<{ rev: number }>>;
  gardenSeats(): Promise<ActionOutcome<Infer<typeof gardenSeatsResult>>>;
  deployGarden(input: Deploy): Promise<ActionOutcome<Infer<typeof deployGardenResult>>>;
}

interface ListedSeat {
  readonly cid: string;
  readonly name: string;
  readonly state: string;
}

function parseListedSeats(data: unknown): readonly ListedSeat[] {
  if (!isPlainRecord(data) || !Array.isArray(data.seats)) return [];
  const out: ListedSeat[] = [];
  for (const raw of data.seats) {
    if (!isPlainRecord(raw)) continue;
    if (typeof raw.cid === "string" && typeof raw.name === "string" && typeof raw.state === "string") {
      out.push({ cid: raw.cid, name: raw.name, state: raw.state });
    }
  }
  return out;
}

function unavailable(messageKey = "This website is unavailable. Reopen it to continue."): ActionOutcome<never> {
  return { ok: false, error: { code: "invalid", retryable: false, messageKey } };
}

export function gardenActions(
  ctx: Pick<DemosCtx, "commandBus">,
  snapshot: () => DemosSnapshot,
  taskFor: (job: string) => DemosTaskDetail | undefined,
): GardenActions {
  const connected = (snap: DemosSnapshot) =>
    snap.me &&
    snap.city &&
    snap.canManageCity &&
    resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins).includes("garden");
  function site(ref: DemosDraftRef) {
    const snap = snapshot();
    const task = taskFor(ref.job);
    if (!connected(snap) || !task || task.bot !== snap.activeBot.id || task.scope !== "self" || task.owner !== snap.me) {
      console.error("Garden preview", !connected(snap) ? "connection unavailable" : "selection changed");
      return;
    }
    const draft = task.deliverables.find((item) => item.id === ref.deliverableId);
    const blobs = draft && gardenBlobs(draft);
    if (!blobs) {
      console.error("Garden preview", "missing manifest");
      return;
    }
    return {
      owner: snap.me,
      blobs,
      version: hashCommandInput({ me: snap.me, city: snap.city, job: ref.job, id: ref.deliverableId, blobs }),
    };
  }
  async function read(ref: DemosDraftRef, expected?: string) {
    const bus = ctx.commandBus;
    const candidate = site(ref);
    if (!candidate || (expected !== undefined && candidate.version !== expected)) return;
    if (!bus) {
      console.error("Garden preview", "disconnected");
      return;
    }
    const files: StudioFile[] = [];
    for (const blob of candidate.blobs) {
      const readFile = () => bus.invoke("garden", "readFile", { cid: blob.cid });
      let result = await readFile();
      if (
        !result.ok &&
        (result.error.code === "not_found" ||
          (result.error.retryable && ["offline", "unavailable", "external_failed"].includes(result.error.code)))
      ) {
        if (site(ref)?.version !== candidate.version) return;
        result = await readFile();
      }
      if (!result.ok) {
        console.error("Garden preview", "file read failed", result.error.code, blob.path === "/index.html" ? "page" : "asset");
        return;
      }
      if (!isPlainRecord(result.data) || !(result.data.bytes instanceof Uint8Array) || result.data.bytes.length !== blob.size) {
        console.error("Garden preview", "invalid file");
        return;
      }
      if (site(ref)?.version !== candidate.version) return;
      files.push({ path: blob.path, bytes: result.data.bytes, type: blob.mime });
    }
    return { bus, files, owner: candidate.owner, version: candidate.version };
  }
  function importProposal(ref: DemosDraftRef) {
    const snap = snapshot();
    const task = taskFor(ref.job);
    if (!connected(snap) || !task || task.bot !== snap.activeBot.id || task.scope !== "self" || task.owner !== snap.me) return;
    const draft = task.deliverables.find((item) => item.id === ref.deliverableId);
    if (!draft || draft.kind !== "plugin_actions") return;
    const preview = previewDeliverable(draft);
    const action =
      preview.kind === "plugin_actions" ? preview.actions.find((item) => item.app === "garden" && item.command === "import") : undefined;
    if (!action) return;
    return { owner: snap.me, task, draft, action };
  }
  async function previewSiteDeliverable(ref: DemosDraftRef): Promise<ActionOutcome<Infer<typeof gardenPreview>>> {
    const content = await read(ref);
    if (!content) return unavailable();
    const res = await content.bus.invoke("garden", "previewStudio", { files: content.files });
    if (!res.ok) return res;
    const data = res.data;
    if (
      !isPlainRecord(data) ||
      data.owner !== content.owner ||
      typeof data.html !== "string" ||
      typeof data.rev !== "number" ||
      site(ref)?.version !== content.version
    ) {
      console.error("Garden preview", "changed during render");
      return unavailable();
    }
    return { ok: true, data: { html: data.html, rev: data.rev, version: content.version } };
  }
  async function previewImportProposal(
    ref: DemosDraftRef,
    proposal: NonNullable<ReturnType<typeof importProposal>>,
  ): Promise<ActionOutcome<Infer<typeof gardenPreview>>> {
    const bus = ctx.commandBus;
    if (!bus) return unavailable();
    const { args } = proposal.action;
    if (Array.isArray(args.files) && args.files.length > 0) {
      const entries: { readonly path: string; readonly cid?: string; readonly bytes?: Uint8Array; readonly type?: string }[] = [];
      for (const raw of args.files) {
        if (!isPlainRecord(raw) || typeof raw.path !== "string") return unavailable();
        const cid = typeof raw.cid === "string" && raw.cid.trim() ? raw.cid.trim() : undefined;
        const bytes = raw.bytes instanceof Uint8Array ? raw.bytes : undefined;
        if (!cid && !bytes) return unavailable();
        const type = typeof raw.type === "string" ? raw.type : undefined;
        entries.push({ path: raw.path, ...(cid ? { cid } : {}), ...(bytes ? { bytes } : {}), ...(type ? { type } : {}) });
      }
      const paths = sitePaths(entries.map((entry) => entry.path));
      if (!paths) return unavailable();
      const files: StudioFile[] = [];
      let totalBytes = 0;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const path = paths[i];
        if (!entry || !path) return unavailable();
        let bytes = entry.bytes;
        if (!bytes) {
          const readFile = () => bus.invoke("garden", "readFile", { cid: entry.cid });
          let result = await readFile();
          if (
            !result.ok &&
            (result.error.code === "not_found" ||
              (result.error.retryable && ["offline", "unavailable", "external_failed"].includes(result.error.code)))
          ) {
            if (importProposal(ref)?.draft.id !== proposal.draft.id) return unavailable();
            result = await readFile();
          }
          if (!result.ok || !isPlainRecord(result.data) || !(result.data.bytes instanceof Uint8Array)) return unavailable();
          bytes = result.data.bytes;
        }
        totalBytes += bytes.byteLength;
        if (bytes.byteLength <= 0 || totalBytes > MAX_BYTES || importProposal(ref)?.draft.id !== proposal.draft.id) return unavailable();
        files.push({ path, bytes, type: inferPreviewMime(path, entry.type) });
      }
      const res = await bus.invoke("garden", "previewStudio", { files });
      if (!res.ok) return res;
      if (!isPlainRecord(res.data) || typeof res.data.html !== "string" || importProposal(ref)?.draft.id !== proposal.draft.id) {
        return unavailable();
      }
      return { ok: true, data: { html: res.data.html, rev: 0, version: proposal.draft.id } };
    }
    if (args.bytes instanceof Uint8Array || (typeof args.bytes === "string" && args.bytes.trim())) {
      let bytes: Uint8Array;
      if (args.bytes instanceof Uint8Array) {
        bytes = args.bytes;
      } else {
        try {
          bytes = Uint8Array.from(atob(args.bytes.trim()), (ch) => ch.charCodeAt(0));
        } catch {
          bytes = new TextEncoder().encode(args.bytes);
        }
      }
      if (bytes.byteLength <= 0 || bytes.byteLength > MAX_BYTES) return unavailable();
      const rawName = typeof args.filename === "string" && args.filename.trim() ? args.filename.trim().replace(/^\//, "") : "index.html";
      const res = await bus.invoke("garden", "previewStudio", {
        files: [{ path: rawName, bytes, type: inferPreviewMime(rawName) }],
      });
      if (res.ok && isPlainRecord(res.data) && typeof res.data.html === "string") {
        if (importProposal(ref)?.draft.id !== proposal.draft.id) return unavailable();
        return { ok: true, data: { html: res.data.html, rev: 0, version: proposal.draft.id } };
      }
      if (rawName.toLowerCase().endsWith(".html") || args.format === "html" || args.format === "static") {
        return { ok: true, data: { html: new TextDecoder().decode(bytes), rev: 0, version: proposal.draft.id } };
      }
    }
    if (typeof args.markdown === "string" && args.markdown.trim()) {
      const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : proposal.draft.title.trim();
      return {
        ok: true,
        data: { html: renderMarkdownPreviewHtml(title, args.markdown), rev: 0, version: proposal.draft.id },
      };
    }
    const fallbackSite = proposal.task.deliverables.findLast((item) => isGardenSite(item));
    if (fallbackSite) {
      const res = await previewSiteDeliverable({ job: ref.job, deliverableId: fallbackSite.id });
      if (!res.ok) return res;
      return { ok: true, data: { html: res.data.html, rev: 0, version: proposal.draft.id } };
    }
    return unavailable();
  }
  return {
    async gardenDraft(bot, seat) {
      const bus = ctx.commandBus;
      const snap = snapshot();
      if (!bus || !connected(snap) || snap.scope !== "self" || snap.activeBot.id !== bot)
        return unavailable("Choose a personal assistant connected to Garden.");
      const cleanSeat = seat?.trim() ?? "";
      const result = await bus.invoke(
        "garden",
        "studioDraft",
        cleanSeat ? { includeFiles: true, seat: cleanSeat } : { includeFiles: true },
        { confirmed: true },
      );
      if (!result.ok) return result;
      const current = snapshot();
      const data = result.data;
      if (!studioFiles.is(data)) return unavailable("Check your Garden draft and its files.");
      const validOwner = cleanSeat ? data.draft.owner.startsWith("did:seat:") : data.draft.owner === snap.me;
      const normalizedPaths = sitePaths(data.draft.files.map((f) => f.path));
      if (
        !validOwner ||
        current.me !== snap.me ||
        current.city !== snap.city ||
        current.scope !== "self" ||
        current.activeBot.id !== snap.activeBot.id ||
        !connected(current) ||
        !normalizedPaths ||
        data.draft.files.reduce((n, f) => n + f.bytes.length, 0) > MAX_BYTES
      )
        return unavailable("Check your Garden draft and its files.");
      return {
        ok: true,
        data: {
          draft: {
            ...data.draft,
            files: data.draft.files.map((f, i) => ({ ...f, path: normalizedPaths[i] ?? f.path })),
          },
        },
      };
    },
    async previewGarden(ref) {
      const proposal = importProposal(ref);
      if (proposal) return previewImportProposal(ref, proposal);
      return previewSiteDeliverable(ref);
    },
    async saveGarden(input) {
      const content = await read(input, input.version);
      if (!content) return unavailable();
      const res = await content.bus.invoke(
        "garden",
        "import",
        { format: "studio", files: content.files, expectedRev: input.expectedRev, expectedOwner: content.owner },
        { confirmed: true },
      );
      if (!res.ok) return res;
      const data = res.data;
      if (!isPlainRecord(data) || data.format !== "studio" || typeof data.rev !== "number") return unavailable();
      return { ok: true, data: { rev: data.rev } };
    },
    async gardenSeats() {
      const bus = ctx.commandBus;
      const snap = snapshot();
      if (!bus || !connected(snap)) return { ok: true, data: { seats: [] } };
      if (!resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins).includes("who")) {
        return { ok: true, data: { seats: [] } };
      }
      const res = await bus.invoke("who", "list", { kind: "seats" });
      if (!res.ok) return { ok: true, data: { seats: [] } };
      const seats = parseListedSeats(res.data)
        .filter((item) => item.state === "open")
        .map(({ cid, name }) => ({ cid, name }));
      return { ok: true, data: { seats } };
    },
    async deployGarden(input) {
      const content = await read(input, input.version);
      if (!content) return unavailable();
      const snap = snapshot();
      if (!resolveBotConnectedPlugins(snap.activeBot, snap.plugins, snap.disabledPlugins).includes("who")) {
        return {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "Connect Who to deploy a reserved visa.",
          },
        };
      }
      const raw = input.seat.trim();
      const stripped = raw.startsWith("did:seat:")
        ? raw.slice("did:seat:".length)
        : raw.startsWith("visa:")
          ? raw.slice("visa:".length)
          : raw;
      const handle = stripped.replace(/^@+/, "").toLowerCase();
      const listed = await content.bus.invoke("who", "list", { kind: "seats" });
      if (!listed.ok) return listed;
      const allSeats = parseListedSeats(listed.data);
      const existing = allSeats.find((item) => item.cid === stripped) ?? allSeats.find((item) => item.name.toLowerCase() === handle);
      let targetCid: string;
      let targetHandle: string;
      let issued = false;
      if (existing) {
        if (existing.state !== "open") {
          return {
            ok: false,
            error: {
              code: "conflict",
              retryable: false,
              messageKey: "This visa has already been claimed.",
            },
          };
        }
        targetCid = existing.cid;
        targetHandle = existing.name;
      } else {
        if (!SEAT_HANDLE.test(handle)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "seat",
              retryable: false,
              messageKey: "A name is 2 to 32 lowercase letters, numbers or hyphens.",
            },
          };
        }
        const created = await content.bus.invoke("who", "issue", { name: handle }, { confirmed: true });
        if (!created.ok) return created;
        if (!isPlainRecord(created.data) || typeof created.data.cid !== "string" || typeof created.data.name !== "string") {
          return unavailable();
        }
        targetCid = created.data.cid;
        targetHandle = created.data.name;
        issued = true;
      }
      const cardName = input.name?.trim();
      if (cardName) {
        const cardRes = await content.bus.invoke("garden", "setCard", { seat: targetCid, name: cardName }, { confirmed: true });
        if (!cardRes.ok) return cardRes;
      }
      if (site(input)?.version !== content.version) return unavailable();
      const imported = await content.bus.invoke(
        "garden",
        "import",
        { format: "static", seat: targetCid, files: content.files },
        { confirmed: true },
      );
      if (!imported.ok) return imported;
      return { ok: true, data: { handle: targetHandle, cid: targetCid, issued } };
    },
  };
}
