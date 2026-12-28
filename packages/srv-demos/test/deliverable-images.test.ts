import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { afterEach, describe, expect, it } from "vitest";
import { DemosConnection } from "../src/connection.ts";
import {
  AgentSecretVault,
  ArtifactAndQuestionStore,
  type ConversationScope,
  createDeliveryAndQuestionExtension,
  DELIVERABLE_IMAGE_MAX_BYTES,
  DemosVmPool,
  extractDeliverableImageRefs,
  type MessageBlock,
  normalizeDeliverableImagePath,
} from "../src/index.ts";

const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"),
);
const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface RemoteHarness {
  readonly root: string;
  readonly remoteRoot: string;
  readonly dataDir: string;
  readonly localWs: string;
  readonly dbPath: string;
  readonly db: DemosConnection;
  readonly store: ArtifactAndQuestionStore;
  readonly vmPool: DemosVmPool;
  readonly conn: Connection;
  readonly cards: MessageBlock[];
  readonly contentReadLog: string[];
  readonly allEnvOps: { readonly op: string; readonly path: string }[];
  attach(
    args: { path: string; name?: string; kind?: string; mime?: string; description?: string },
    scopeOverride?: Partial<ConversationScope>,
    extOpts?: { maxDeliverableImageBytes?: number; maxDeliverableImagesTotalBytes?: number },
  ): Promise<{ isError: boolean; text: string }>;
  disconnectAndRemoveRemote(): Promise<void>;
}

function openRemoteHarness(opts?: { ownerId?: string; botId?: string; threadId?: string; persistDb?: boolean }): RemoteHarness {
  const root = makeTempDir("pol-f7-srv-");
  const remoteRoot = join(root, "remote-vm");
  const dataDir = join(root, "demos-data");
  mkdirSync(join(remoteRoot, "work", "deck"), { recursive: true });
  mkdirSync(join(remoteRoot, "outputs"), { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const ownerId = opts?.ownerId ?? "did:zu:alice";
  const botId = opts?.botId ?? "demos";
  const threadId = opts?.threadId ?? "thr_f7_main";
  const dbPath = opts?.persistDb ? join(dataDir, "demos.sqlite") : ":memory:";
  const db = new DemosConnection(dbPath);
  const vault = new AgentSecretVault(db, dataDir);
  const conn = new Connection({ command: [localDaemon()] });
  const vmPool = new DemosVmPool({
    dataDir,
    vault,
    remoteConnectionFactory: (key) => (key === `${ownerId}:${botId}` ? { connection: conn, cwd: remoteRoot } : undefined),
  });
  const localWs = vmPool.botWorkspaceDir(ownerId, botId);

  const cards: MessageBlock[] = [];
  const store = new ArtifactAndQuestionStore({
    db,
    dataDir,
    appendThreadBlock: (_tid, _oid, _bid, block) => cards.push(block),
    updateThreadBlock: () => undefined,
  });

  let closed = false;
  const closeAll = async () => {
    if (closed) return;
    closed = true;
    await conn.close().catch(() => undefined);
    await vmPool.close().catch(() => undefined);
    if (db.isOpen) db.close();
  };
  cleanups.push(closeAll);

  const contentReadLog: string[] = [];
  const allEnvOps: { readonly op: string; readonly path: string }[] = [];

  const wrapCountingEnv = (rawEnv: ReturnType<DemosVmPool["resolveEnv"]>) =>
    new Proxy(rawEnv, {
      get(target, prop, receiver) {
        const val = Reflect.get(target, prop, receiver);
        if (typeof val !== "function") return val;
        if (prop === "openBinaryReader") {
          return async (...args: unknown[]) => {
            const p = String(args[0] ?? "");
            allEnvOps.push({ op: "openBinaryReader", path: p });
            const res = await val.apply(target, args);
            if (!res.ok) return res;
            const reader = res.value;
            return {
              ok: true as const,
              value: {
                info: reader.info.bind(reader),
                scanLines: reader.scanLines.bind(reader),
                close: reader.close.bind(reader),
                async read(offset: number, length: number, context: unknown) {
                  contentReadLog.push(p);
                  return await reader.read(offset, length, context);
                },
              },
            };
          };
        }
        if (prop === "readBinaryFile" || prop === "canonicalPath" || prop === "fileInfo") {
          return async (...args: unknown[]) => {
            const p = String(args[0] ?? "");
            allEnvOps.push({ op: String(prop), path: p });
            if (prop === "readBinaryFile") contentReadLog.push(p);
            return await val.apply(target, args);
          };
        }
        return val.bind(target);
      },
    });

  return {
    root,
    remoteRoot,
    dataDir,
    localWs,
    dbPath,
    db,
    store,
    vmPool,
    conn,
    cards,
    contentReadLog,
    allEnvOps,
    async attach(args, scopeOverride, extOpts) {
      const scope: ConversationScope = {
        conversationId: 1,
        isSubagent: false,
        threadId,
        ownerId,
        askerId: ownerId,
        forOwner: true,
        botId,
        botOnly: false,
        isGroupThread: false,
        ...scopeOverride,
      };
      const wsScope = {
        ownerId: scope.ownerId,
        botId: scope.botId,
        ...(scope.forOwner ? {} : { guestThreadId: scope.threadId }),
      };
      const env = wrapCountingEnv(vmPool.resolveEnv(wsScope));
      const ext = createDeliveryAndQuestionExtension({
        store,
        resolveScope: () => scope,
        resolveWorkspaceDir: (s) => vmPool.botWorkspaceDir(s.ownerId, s.botId, s.forOwner ? undefined : s.threadId),
        ...extOpts,
      });
      const tool = ext.tools?.find((t) => t.name === "attach_artifact");
      if (!tool) throw new Error("attach_artifact tool missing");
      const res = await tool.execute(args, { conversationId: 1, taskId: 1, env } as never, BACKGROUND_CONTEXT);
      const output = "output" in res && Array.isArray(res.output) ? res.output : [];
      const text = output.map((p) => (p.type === "text" ? p.text : "")).join("\n");
      return { isError: "isError" in res && Boolean(res.isError), text };
    },
    async disconnectAndRemoveRemote() {
      await conn.close().catch(() => undefined);
      rmSync(remoteRoot, { recursive: true, force: true });
    },
  };
}

describe("deliverable image extraction and version-bound attach_artifact", () => {
  it("normalizes safe relative paths and rejects traversal, host paths, and cross-bot mounts", () => {
    expect(normalizeDeliverableImagePath("work/deck/slide-03.png", { botId: "demos" })).toBe("work/deck/slide-03.png");
    expect(normalizeDeliverableImagePath("./work/./deck/slide-03.png", { botId: "demos" })).toBe("work/deck/slide-03.png");
    expect(normalizeDeliverableImagePath("/workspace/bots/demos/work/deck/slide-03.png", { botId: "demos" })).toBe(
      "work/deck/slide-03.png",
    );
    expect(normalizeDeliverableImagePath("/workspace/bots/other/work/deck/slide-03.png", { botId: "demos" })).toBeUndefined();
    expect(normalizeDeliverableImagePath("../../vault.key", { botId: "demos" })).toBeUndefined();
    expect(normalizeDeliverableImagePath("/etc/passwd", { botId: "demos" })).toBeUndefined();
    expect(normalizeDeliverableImagePath("~/secret.png", { botId: "demos" })).toBeUndefined();
    expect(normalizeDeliverableImagePath("https://example.com/a.png", { botId: "demos" })).toBeUndefined();
  });

  it("extracts standalone Markdown, JSON blocks (src/mediaPath/path), and skips non-articles, CIDs, and external links", () => {
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify({
        workKind: "article",
        editions: [
          { lang: "en", markdown: "![One](work/deck/slide-01.png)\n\n![Ext](https://example.com/a.png)" },
          {
            lang: "th",
            blocks: [
              { kind: "image", src: "work/deck/slide-01.png" },
              { kind: "image", mediaPath: "work/deck/slide-02.png" },
              { kind: "image", path: "work/deck/slide-03.png" },
              { kind: "image", cid: "bafkreifr76oi5i5hqc5nbgzunrbd2lioi2avsjuhtmmoqqozfa3wvfdgia" },
            ],
          },
        ],
      }),
    );
    const extracted = extractDeliverableImageRefs({
      name: "tri.json",
      mime: "application/json",
      bytes: jsonBytes,
      botId: "demos",
    });
    expect(extracted.isArticleDeliverable).toBe(true);
    expect(extracted.refs.filter((r) => r.kind === "relative").map((r) => r.relPath)).toEqual([
      "work/deck/slide-01.png",
      "work/deck/slide-01.png",
      "work/deck/slide-02.png",
      "work/deck/slide-03.png",
    ]);
    expect(extracted.refs.some((r) => r.kind === "cid")).toBe(true);
    expect(extracted.refs.some((r) => r.kind === "external")).toBe(true);

    const plainReport = extractDeliverableImageRefs({
      name: "events.md",
      artifactKind: "document",
      mime: "text/markdown",
      bytes: new TextEncoder().encode("# Events\n\n![Ignored](work/missing.png)\n"),
      botId: "demos",
    });
    expect(plainReport.isArticleDeliverable).toBe(false);
    expect(plainReport.refs).toEqual([]);

    const typedRecordJson = extractDeliverableImageRefs({
      name: "notice.json",
      mime: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify({ type: "notice/post", title: "Notice", text: "Hello" })),
      botId: "demos",
    });
    expect(typedRecordJson.isArticleDeliverable).toBe(false);
    expect(typedRecordJson.refs).toEqual([]);

    const typedRecordWithBlocks = extractDeliverableImageRefs({
      name: "notice-blocks.json",
      mime: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify({ type: "notice/post", blocks: [{ kind: "image", src: "work/deck/slide-01.png" }] })),
      botId: "demos",
    });
    expect(typedRecordWithBlocks.isArticleDeliverable).toBe(false);
    expect(typedRecordWithBlocks.refs).toEqual([]);

    const nonArticleReportJson = extractDeliverableImageRefs({
      name: "summary.json",
      mime: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify({ kind: "report", title: "Summary" })),
      botId: "demos",
    });
    expect(nonArticleReportJson.isArticleDeliverable).toBe(false);
    expect(nonArticleReportJson.refs).toEqual([]);

    const articleKindJson = extractDeliverableImageRefs({
      name: "story.json",
      mime: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify({ kind: "post_article", blocks: [{ kind: "image", src: "work/deck/slide-02.png" }] })),
      botId: "demos",
    });
    expect(articleKindJson.isArticleDeliverable).toBe(true);
    expect(articleKindJson.refs.filter((r) => r.kind === "relative").map((r) => r.relPath)).toEqual(["work/deck/slide-02.png"]);

    const articleFmMd = extractDeliverableImageRefs({
      name: "notes.md",
      artifactKind: "document",
      mime: "text/markdown",
      bytes: new TextEncoder().encode("---\nkind: post_article\n---\n# Story\n\n![Cover](work/deck/slide-03.png)\n"),
      botId: "demos",
    });
    expect(articleFmMd.isArticleDeliverable).toBe(true);
    expect(articleFmMd.refs.filter((r) => r.kind === "relative").map((r) => r.relPath)).toEqual(["work/deck/slide-03.png"]);

    const reportFmMd = extractDeliverableImageRefs({
      name: "notes.md",
      artifactKind: "document",
      mime: "text/markdown",
      bytes: new TextEncoder().encode("---\nkind: report\n---\n# Report\n\n![Ignored](work/missing.png)\n"),
      botId: "demos",
    });
    expect(reportFmMd.isArticleDeliverable).toBe(false);
    expect(reportFmMd.refs).toEqual([]);

    const noticeKindJson = extractDeliverableImageRefs({
      name: "announcement.json",
      mime: "application/json",
      bytes: new TextEncoder().encode(
        JSON.stringify({ kind: "bulletin_notice", blocks: [{ kind: "image", src: "work/deck/slide-01.png" }] }),
      ),
      botId: "demos",
    });
    expect(noticeKindJson.isArticleDeliverable).toBe(false);
    expect(noticeKindJson.refs).toEqual([]);

    const noticeFmMd = extractDeliverableImageRefs({
      name: "announcement.md",
      artifactKind: "bulletin_notice",
      mime: "text/markdown",
      bytes: new TextEncoder().encode("---\nkind: bulletin_notice\n---\n# Notice\n\n![Ignored](work/missing.png)\n"),
      botId: "demos",
    });
    expect(noticeFmMd.isArticleDeliverable).toBe(false);
    expect(noticeFmMd.refs).toEqual([]);

    const actionsJson = extractDeliverableImageRefs({
      name: "actions.json",
      mime: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify({ kind: "plugin_actions", title: "Actions" })),
      botId: "demos",
    });
    expect(actionsJson.isArticleDeliverable).toBe(false);
    expect(actionsJson.refs).toEqual([]);
  });

  it("reads each unique remote image at most once across trilingual editions, preserves draft bytes verbatim, emits no extra cards, and survives disconnect and reopen", async () => {
    const h = openRemoteHarness({ persistDb: true });
    writeFileSync(join(h.remoteRoot, "work", "deck", "slide-03.png"), PNG_1X1);
    writeFileSync(join(h.remoteRoot, "work", "deck", "fig-02.png"), PNG_2X1);
    mkdirSync(join(h.localWs, "work", "deck"), { recursive: true });
    writeFileSync(join(h.localWs, "work", "deck", "slide-03.png"), PNG_2X1);

    const trilingualJson = JSON.stringify({
      workKind: "article",
      work: "holiday-tri",
      editions: [
        { lang: "en", title: "EN", markdown: "## A\n\n![S3](work/deck/slide-03.png)\n\n![F2](work/deck/fig-02.png)" },
        { lang: "zh-Hans", title: "ZH", markdown: "## B\n\n![S3](./work/deck/slide-03.png)\n\n![F2](work/deck/fig-02.png)" },
        {
          lang: "th",
          title: "TH",
          blocks: [
            { kind: "image", src: "/workspace/bots/demos/work/deck/slide-03.png", slide: 3 },
            { kind: "image", mediaPath: "work/deck/fig-02.png" },
            { kind: "image", path: "work/deck/slide-03.png" },
          ],
        },
      ],
    });
    const expectedDraftBytes = Buffer.from(trilingualJson, "utf8");
    writeFileSync(join(h.remoteRoot, "outputs", "holiday.json"), expectedDraftBytes);

    const res = await h.attach({ path: "outputs/holiday.json", name: "holiday.json", kind: "article" });
    expect(res.isError).toBe(false);
    const meta = JSON.parse(res.text) as { artifactId: string; version: number };
    expect(meta.version).toBe(1);

    const imageReads = h.contentReadLog.filter((p) => p !== "outputs/holiday.json");
    expect(imageReads).toEqual(["work/deck/slide-03.png", "work/deck/fig-02.png"]);
    expect(h.cards).toHaveLength(1);
    expect(h.store.countArtifacts("thr_f7_main")).toBe(1);

    const storedDraft = h.store.readArtifactBytes(meta.artifactId);
    expect(storedDraft).toBeDefined();
    if (!storedDraft) throw new Error("expected storedDraft");
    expect(Buffer.compare(storedDraft.bytes, expectedDraftBytes)).toBe(0);
    expect(storedDraft.artifact.imagesBound).toBe(true);

    await h.disconnectAndRemoveRemote();
    h.db.close();

    const reopenedDb = new DemosConnection(h.dbPath);
    cleanups.push(() => {
      if (reopenedDb.isOpen) reopenedDb.close();
    });
    const reopenedStore = new ArtifactAndQuestionStore({
      db: reopenedDb,
      dataDir: h.dataDir,
      appendThreadBlock: () => undefined,
      updateThreadBlock: () => undefined,
    });

    const boundSlide = reopenedStore.readBoundImageBytes({
      artifactId: meta.artifactId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_f7_main",
      relPath: "work/deck/slide-03.png",
    });
    const boundFig = reopenedStore.readBoundImageBytes({
      artifactId: meta.artifactId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_f7_main",
      relPath: "work/deck/fig-02.png",
    });
    expect(boundSlide && Buffer.compare(boundSlide.bytes, PNG_1X1)).toBe(0);
    expect(boundFig && Buffer.compare(boundFig.bytes, PNG_2X1)).toBe(0);

    expect(
      reopenedStore.readBoundImageBytes({
        artifactId: meta.artifactId,
        ownerId: "did:zu:bob",
        botId: "demos",
        threadId: "thr_f7_main",
        relPath: "work/deck/slide-03.png",
      }),
    ).toBeUndefined();
    expect(
      reopenedStore.readBoundImageBytes({
        artifactId: meta.artifactId,
        ownerId: "did:zu:alice",
        botId: "other-bot",
        threadId: "thr_f7_main",
        relPath: "work/deck/slide-03.png",
      }),
    ).toBeUndefined();
    expect(
      reopenedStore.readBoundImageBytes({
        artifactId: meta.artifactId,
        ownerId: "did:zu:alice",
        botId: "demos",
        threadId: "thr_other",
        relPath: "work/deck/slide-03.png",
      }),
    ).toBeUndefined();
  });

  it("isolates v1 and v2 on same-path image replacement, distinguishes same-name files in different directories, and keeps v1 intact on failed update + clean retry", async () => {
    const h = openRemoteHarness();
    mkdirSync(join(h.remoteRoot, "deck-a"), { recursive: true });
    mkdirSync(join(h.remoteRoot, "deck-b"), { recursive: true });
    writeFileSync(join(h.remoteRoot, "deck-a", "slide-03.png"), PNG_1X1);
    writeFileSync(join(h.remoteRoot, "deck-b", "slide-03.png"), PNG_2X1);

    const draftV1 = `---\nworkKind: article\nwork: v-swap\nlang: en\n---\n# V1\n\n![A](deck-a/slide-03.png)\n\n![B](deck-b/slide-03.png)\n`;
    writeFileSync(join(h.remoteRoot, "outputs", "swap.md"), draftV1, "utf8");

    const r1 = await h.attach({ path: "outputs/swap.md", name: "swap.md", kind: "article" });
    expect(r1.isError).toBe(false);
    const v1Id = (JSON.parse(r1.text) as { artifactId: string }).artifactId;

    const draftBadV2 = `---\nworkKind: article\nwork: v-swap\nlang: en\n---\n# Bad V2\n\n![A](deck-a/slide-03.png)\n\n![Missing](deck-c/slide-03.png)\n`;
    writeFileSync(join(h.remoteRoot, "outputs", "swap.md"), draftBadV2, "utf8");
    const rFail = await h.attach({ path: "outputs/swap.md", name: "swap.md", kind: "article" });
    expect(rFail.isError).toBe(true);
    expect(rFail.text).toContain("deck-c/slide-03.png");
    expect(rFail.text).not.toContain(h.root);
    expect(h.store.countArtifacts("thr_f7_main")).toBe(1);
    expect(h.cards).toHaveLength(1);
    expect(readFileSync(join(h.remoteRoot, "outputs", "swap.md"), "utf8")).toBe(draftBadV2);

    writeFileSync(join(h.remoteRoot, "deck-a", "slide-03.png"), PNG_2X1);
    writeFileSync(join(h.remoteRoot, "deck-b", "slide-03.png"), PNG_1X1);
    const draftV2 = `---\nworkKind: article\nwork: v-swap\nlang: en\n---\n# V2\n\n![A](deck-a/slide-03.png)\n\n![B](deck-b/slide-03.png)\n`;
    writeFileSync(join(h.remoteRoot, "outputs", "swap.md"), draftV2, "utf8");
    const r2 = await h.attach({ path: "outputs/swap.md", name: "swap.md", kind: "article" });
    expect(r2.isError).toBe(false);
    const v2Meta = JSON.parse(r2.text) as { artifactId: string; version: number };
    expect(v2Meta.version).toBe(2);

    await h.disconnectAndRemoveRemote();

    const v1A = h.store.readBoundImageBytes({
      artifactId: v1Id,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_f7_main",
      relPath: "deck-a/slide-03.png",
    });
    const v1B = h.store.readBoundImageBytes({
      artifactId: v1Id,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_f7_main",
      relPath: "deck-b/slide-03.png",
    });
    const v2A = h.store.readBoundImageBytes({
      artifactId: v2Meta.artifactId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_f7_main",
      relPath: "deck-a/slide-03.png",
    });
    const v2B = h.store.readBoundImageBytes({
      artifactId: v2Meta.artifactId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_f7_main",
      relPath: "deck-b/slide-03.png",
    });
    expect(v1A && Buffer.compare(v1A.bytes, PNG_1X1)).toBe(0);
    expect(v1B && Buffer.compare(v1B.bytes, PNG_2X1)).toBe(0);
    expect(v2A && Buffer.compare(v2A.bytes, PNG_2X1)).toBe(0);
    expect(v2B && Buffer.compare(v2B.bytes, PNG_1X1)).toBe(0);
  });

  it("blocks traversal, escaping symlinks, empty files, oversized files before reading content, invalid types, directories, and disconnect", async () => {
    const h = openRemoteHarness();
    const outsideSecret = join(h.root, "outside.png");
    writeFileSync(outsideSecret, PNG_1X1);
    symlinkSync(outsideSecret, join(h.remoteRoot, "work", "deck", "escape.png"));
    writeFileSync(join(h.remoteRoot, "work", "deck", "empty.png"), new Uint8Array(0));
    writeFileSync(join(h.remoteRoot, "work", "deck", "fake.png"), "not a real png", "utf8");
    writeFileSync(join(h.remoteRoot, "work", "deck", "secret.key"), PNG_1X1);
    mkdirSync(join(h.remoteRoot, "work", "deck", "dir.png"), { recursive: true });
    writeFileSync(join(h.remoteRoot, "work", "deck", "overlimit.png"), Buffer.concat([PNG_1X1, Buffer.alloc(1024)]));

    const failCases: { name: string; imgRef: string; extOpts?: { maxDeliverableImageBytes?: number }; expectZeroContentRead: boolean }[] = [
      { name: "traversal", imgRef: "../../outside.png", expectZeroContentRead: true },
      { name: "abs-host", imgRef: outsideSecret, expectZeroContentRead: true },
      { name: "other-bot", imgRef: "/workspace/bots/other-bot/work/deck/slide-03.png", expectZeroContentRead: true },
      { name: "symlink", imgRef: "work/deck/escape.png", expectZeroContentRead: true },
      { name: "empty", imgRef: "work/deck/empty.png", expectZeroContentRead: true },
      { name: "dir", imgRef: "work/deck/dir.png", expectZeroContentRead: true },
      { name: "bad-ext", imgRef: "work/deck/secret.key", expectZeroContentRead: true },
      {
        name: "oversize-25m-cap",
        imgRef: "work/deck/overlimit.png",
        extOpts: { maxDeliverableImageBytes: 256 },
        expectZeroContentRead: true,
      },
      { name: "bad-magic", imgRef: "work/deck/fake.png", expectZeroContentRead: false },
    ];

    for (const tc of failCases) {
      h.contentReadLog.length = 0;
      const md = `---\nworkKind: article\nwork: fail-${tc.name}\nlang: en\n---\n# Test\n\n![Img](${tc.imgRef})\n`;
      writeFileSync(join(h.remoteRoot, "outputs", `${tc.name}.md`), md, "utf8");
      const r = await h.attach({ path: `outputs/${tc.name}.md`, name: `${tc.name}.md`, kind: "article" }, undefined, tc.extOpts);
      expect(r.isError, tc.name).toBe(true);
      expect(r.text, tc.name).not.toContain(h.root);
      if (tc.expectZeroContentRead) {
        const imgContentReads = h.contentReadLog.filter((p) => p !== `outputs/${tc.name}.md`);
        expect(imgContentReads, tc.name).toEqual([]);
      }
    }

    const hugeFile = join(h.remoteRoot, "work", "deck", "over25mib.png");
    writeFileSync(hugeFile, Buffer.alloc(DELIVERABLE_IMAGE_MAX_BYTES + 1));
    h.contentReadLog.length = 0;
    writeFileSync(
      join(h.remoteRoot, "outputs", "huge.md"),
      `---\nworkKind: article\nwork: huge\nlang: en\n---\n# Huge\n\n![Huge](work/deck/over25mib.png)\n`,
      "utf8",
    );
    const rHuge = await h.attach({ path: "outputs/huge.md", name: "huge.md", kind: "article" });
    expect(rHuge.isError).toBe(true);
    expect(rHuge.text).toContain("25 MiB");
    expect(h.contentReadLog.filter((p) => p !== "outputs/huge.md")).toEqual([]);

    expect(h.store.countArtifacts("thr_f7_main")).toBe(0);
    expect(h.cards).toHaveLength(0);

    writeFileSync(join(h.remoteRoot, "work", "deck", "slide-03.png"), PNG_1X1);
    mkdirSync(join(h.localWs, "work", "deck"), { recursive: true });
    writeFileSync(join(h.localWs, "work", "deck", "slide-03.png"), PNG_2X1);
    writeFileSync(
      join(h.remoteRoot, "outputs", "dc.md"),
      `---\nworkKind: article\nwork: dc\nlang: en\n---\n# DC\n\n![S3](work/deck/slide-03.png)\n`,
      "utf8",
    );
    await h.conn.close();
    const rDc = await h.attach({ path: "outputs/dc.md", name: "dc.md", kind: "article" });
    expect(rDc.isError).toBe(true);
    expect(h.store.countArtifacts("thr_f7_main")).toBe(0);
  });

  it("enforces guest isolation, group shared-workspace provenance, and explicit same-thread attachment disambiguation", async () => {
    const h = openRemoteHarness();
    writeFileSync(join(h.remoteRoot, "work", "deck", "owner-only.png"), PNG_1X1);

    const guestWs = h.vmPool.botWorkspaceDir("did:zu:alice", "demos", "thr_guest");
    writeFileSync(
      join(guestWs, "outputs", "guest-leak.md"),
      `---\nworkKind: article\nwork: guest-leak\nlang: en\n---\n# Guest\n\n![Owner](work/deck/owner-only.png)\n`,
      "utf8",
    );
    const guestLeak = await h.attach(
      { path: "outputs/guest-leak.md", name: "guest-leak.md", kind: "article" },
      { threadId: "thr_guest", askerId: "did:zu:bob", forOwner: false, isGroupThread: true },
    );
    expect(guestLeak.isError).toBe(true);
    expect(h.store.countArtifacts("thr_guest")).toBe(0);

    const otherThreadArt = h.store.saveArtifact({
      ownerId: "did:zu:alice",
      threadId: "thr_other",
      botId: "demos",
      name: "room-01.png",
      artifactKind: "input",
      mime: "image/png",
      bytes: PNG_1X1,
      emitBlock: false,
    });
    mkdirSync(join(h.remoteRoot, "inputs"), { recursive: true });
    writeFileSync(join(h.remoteRoot, "inputs", `${otherThreadArt.artifactId}-room-01.png`), PNG_1X1);
    writeFileSync(join(h.remoteRoot, "inputs", "room-01.png"), PNG_1X1);

    writeFileSync(
      join(h.remoteRoot, "outputs", "cross-id.md"),
      `---\nworkKind: article\nwork: cross-id\nlang: en\n---\n# Cross\n\n![Cross](inputs/${otherThreadArt.artifactId}-room-01.png)\n`,
      "utf8",
    );
    const crossIdRes = await h.attach({ path: "outputs/cross-id.md", name: "cross-id.md", kind: "article" });
    expect(crossIdRes.isError).toBe(true);

    writeFileSync(
      join(h.remoteRoot, "outputs", "cross-input.md"),
      `---\nworkKind: article\nwork: cross-input\nlang: en\n---\n# Cross Input\n\n![Cross](inputs/room-01.png)\n`,
      "utf8",
    );
    const crossInputRes = await h.attach({ path: "outputs/cross-input.md", name: "cross-input.md", kind: "article" });
    expect(crossInputRes.isError).toBe(true);

    writeFileSync(
      join(h.remoteRoot, "outputs", "group-shared.md"),
      `---\nworkKind: article\nwork: group-shared\nlang: en\n---\n# Group\n\n![Shared](work/deck/owner-only.png)\n`,
      "utf8",
    );
    for (const botOnly of [false, true]) {
      h.contentReadLog.length = 0;
      const groupDenied = await h.attach(
        { path: "outputs/group-shared.md", name: "group-shared.md", kind: "article" },
        { threadId: "thr_group_owner", forOwner: true, isGroupThread: true, botOnly },
      );
      expect(groupDenied.isError, `botOnly=${botOnly}`).toBe(true);
      expect(h.contentReadLog.filter((p) => p !== "outputs/group-shared.md")).toEqual([]);
    }

    const groupImg1 = h.store.saveArtifact({
      ownerId: "did:zu:alice",
      threadId: "thr_group_owner",
      botId: "demos",
      name: "photo.png",
      artifactKind: "input",
      mime: "image/png",
      bytes: PNG_1X1,
      emitBlock: false,
    });
    const groupImg2 = h.store.saveArtifact({
      ownerId: "did:zu:alice",
      threadId: "thr_group_owner",
      botId: "demos",
      name: "photo.png",
      artifactKind: "input",
      mime: "image/png",
      bytes: PNG_2X1,
      emitBlock: false,
    });

    writeFileSync(
      join(h.remoteRoot, "outputs", "group-ambig.md"),
      `---\nworkKind: article\nwork: group-ambig\nlang: en\n---\n# Ambiguous\n\n![P](inputs/photo.png)\n`,
      "utf8",
    );
    const ambigRes = await h.attach(
      { path: "outputs/group-ambig.md", name: "group-ambig.md", kind: "article" },
      { threadId: "thr_group_owner", forOwner: true, isGroupThread: true },
    );
    expect(ambigRes.isError).toBe(true);

    writeFileSync(
      join(h.remoteRoot, "outputs", "group-explicit.md"),
      `---\nworkKind: article\nwork: group-explicit\nlang: en\n---\n# Explicit\n\n![P1](inputs/${groupImg1.artifactId}-photo.png)\n\n![P2](inputs/${groupImg2.artifactId}-photo.png)\n`,
      "utf8",
    );
    const explicitRes = await h.attach(
      { path: "outputs/group-explicit.md", name: "group-explicit.md", kind: "article" },
      { threadId: "thr_group_owner", forOwner: true, isGroupThread: true },
    );
    expect(explicitRes.isError).toBe(false);
    const explicitId = (JSON.parse(explicitRes.text) as { artifactId: string }).artifactId;
    const b1 = h.store.readBoundImageBytes({
      artifactId: explicitId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_group_owner",
      relPath: `inputs/${groupImg1.artifactId}-photo.png`,
    });
    const b2 = h.store.readBoundImageBytes({
      artifactId: explicitId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_group_owner",
      relPath: `inputs/${groupImg2.artifactId}-photo.png`,
    });
    expect(b1 && sha256Hex(b1.bytes)).toBe(sha256Hex(PNG_1X1));
    expect(b2 && sha256Hex(b2.bytes)).toBe(sha256Hex(PNG_2X1));

    const uniqueInput = h.store.saveArtifact({
      ownerId: "did:zu:alice",
      threadId: "thr_group_owner",
      botId: "demos",
      name: "unique-room.png",
      artifactKind: "input",
      mime: "image/png",
      bytes: PNG_1X1,
      emitBlock: false,
    });
    expect(uniqueInput.artifactId).toMatch(/^art_/);
    writeFileSync(
      join(h.remoteRoot, "outputs", "group-unique-input.md"),
      `---\nworkKind: article\nwork: group-unique-input\nlang: en\n---\n# Unique\n\n![Room](inputs/unique-room.png)\n`,
      "utf8",
    );
    const uniqueRes = await h.attach(
      { path: "outputs/group-unique-input.md", name: "group-unique-input.md", kind: "article" },
      { threadId: "thr_group_owner", forOwner: true, isGroupThread: true },
    );
    expect(uniqueRes.isError).toBe(false);
    const uniqueArtId = (JSON.parse(uniqueRes.text) as { artifactId: string }).artifactId;
    const boundUnique = h.store.readBoundImageBytes({
      artifactId: uniqueArtId,
      ownerId: "did:zu:alice",
      botId: "demos",
      threadId: "thr_group_owner",
      relPath: "inputs/unique-room.png",
    });
    expect(boundUnique && Buffer.compare(boundUnique.bytes, PNG_1X1)).toBe(0);
  });

  it("enforces total image budget before reading overflow files and never borrows older bound or same-basename images when remote file disappears", async () => {
    const h = openRemoteHarness();
    writeFileSync(join(h.remoteRoot, "work", "deck", "slide-01.png"), PNG_1X1);
    writeFileSync(join(h.remoteRoot, "work", "deck", "slide-02.png"), PNG_2X1);
    writeFileSync(
      join(h.remoteRoot, "outputs", "budget.md"),
      `---\nworkKind: article\nwork: budget\nlang: en\n---\n# Budget\n\n![1](work/deck/slide-01.png)\n\n![2](work/deck/slide-02.png)\n`,
      "utf8",
    );
    h.contentReadLog.length = 0;
    const overTotal = await h.attach({ path: "outputs/budget.md", name: "budget.md", kind: "article" }, undefined, {
      maxDeliverableImagesTotalBytes: 100,
    });
    expect(overTotal.isError).toBe(true);
    expect(overTotal.text).toContain("work/deck/slide-02.png");
    expect(h.contentReadLog.filter((p) => p !== "outputs/budget.md")).toEqual(["work/deck/slide-01.png"]);

    writeFileSync(
      join(h.remoteRoot, "outputs", "no-borrow.md"),
      `---\nworkKind: article\nwork: no-borrow\nlang: en\n---\n# V1\n\n![1](work/deck/slide-01.png)\n`,
      "utf8",
    );
    const v1 = await h.attach({ path: "outputs/no-borrow.md", name: "no-borrow.md", kind: "article" });
    expect(v1.isError).toBe(false);

    h.store.saveArtifact({
      ownerId: "did:zu:alice",
      threadId: "thr_f7_main",
      botId: "demos",
      name: "slide-01.png",
      artifactKind: "output",
      mime: "image/png",
      bytes: PNG_2X1,
      sourcePath: "other/slide-01.png",
      emitBlock: false,
    });
    rmSync(join(h.remoteRoot, "work", "deck", "slide-01.png"));
    const v2Fail = await h.attach({ path: "outputs/no-borrow.md", name: "no-borrow.md", kind: "article" });
    expect(v2Fail.isError).toBe(true);
    expect(v2Fail.text).toContain("work/deck/slide-01.png");
    expect(
      h.store.listArtifacts({ ownerId: "did:zu:alice", threadId: "thr_f7_main" }).filter((a) => a.name === "no-borrow.md"),
    ).toHaveLength(1);
  });

  it("upgrades pre-fix demos_artifacts tables cleanly without touching or backfilling legacy records and makes zero remote image reads for imageless or CID-only articles", async () => {
    const dir = makeTempDir("pol-f7-legacy-");
    const dbPath = join(dir, "legacy.sqlite");
    const legacyDb = new DemosConnection(dbPath);
    const artDir = join(dir, "artifacts");
    mkdirSync(artDir, { recursive: true });
    const legacyBytes = Buffer.from("# Legacy\n", "utf8");
    const legacySha = sha256Hex(legacyBytes);
    const legacyBlob = join(artDir, legacySha);
    writeFileSync(legacyBlob, legacyBytes);
    legacyDb.exec(`
      CREATE TABLE demos_artifacts (
        artifact_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        artifact_kind TEXT NOT NULL,
        mime TEXT NOT NULL,
        description TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        blob_path TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
    `);
    legacyDb
      .prepare(
        `INSERT INTO demos_artifacts (artifact_id, owner_id, thread_id, bot_id, name, version, artifact_kind, mime, description, size_bytes, sha256, blob_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "art_legacy_1",
        "did:zu:alice",
        "thr_old",
        "demos",
        "old.md",
        1,
        "article",
        "text/markdown",
        "old",
        legacyBytes.byteLength,
        legacySha,
        legacyBlob,
        1000,
      );
    legacyDb.close();

    const upgradedDb = new DemosConnection(dbPath);
    cleanups.push(() => {
      if (upgradedDb.isOpen) upgradedDb.close();
    });
    const store = new ArtifactAndQuestionStore({
      db: upgradedDb,
      dataDir: dir,
      appendThreadBlock: () => undefined,
      updateThreadBlock: () => undefined,
    });
    const legacy = store.getArtifact("art_legacy_1");
    expect(legacy).toBeDefined();
    expect(legacy?.imagesBound).toBeUndefined();
    expect(store.listBoundImages({ artifactId: "art_legacy_1", ownerId: "did:zu:alice", botId: "demos", threadId: "thr_old" })).toEqual([]);

    const h = openRemoteHarness();
    writeFileSync(
      join(h.remoteRoot, "outputs", "text-and-cid.md"),
      `---\nworkKind: article\nwork: cid-only\nlang: en\n---\n# CID Only\n\n![Cid](cid:bafkreifr76oi5i5hqc5nbgzunrbd2lioi2avsjuhtmmoqqozfa3wvfdgia)\n\n![Ext](https://example.com/pic.png)\n`,
      "utf8",
    );
    const r = await h.attach({ path: "outputs/text-and-cid.md", name: "text-and-cid.md", kind: "article" });
    expect(r.isError).toBe(false);
    expect(h.contentReadLog).toEqual(["outputs/text-and-cid.md"]);
  });
});
