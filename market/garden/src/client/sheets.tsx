import { clockOpts } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Sheet } from "@pol/ui-kit/sheet";
import { ArrowDown, ArrowUp, Check, Copy, ExternalLink, Share2, Star } from "lucide-react";
import { createElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { Garden, Version } from "../model.ts";
import { cleanHref, contactHref, pageOf, pageText, siteText } from "./lib/blocks.ts";
import { exportReading, BIG as FILE_BIG, gardenFile } from "./lib/file.ts";
import { NameRow } from "./name-row.tsx";
import type { Answer, Env, GardenFace, SheetAsk, SvgNode, T } from "./store.ts";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
const GARDEN = (t: T): string => t("Garden", { $ctx: "App name: Garden, a person's own website" });
const stamp = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const day = (ts: number): string => fmt.dateTime(ts, { year: "numeric", month: "numeric", day: "numeric", ...clockOpts() });

const addressOf = (g: Garden, plot = ""): string => `/@${g.handle || g.short}${plot ? `/${plot}` : ""}`;

const MB = 1_048_576;
export function formatSpace(used: number, quota: number): string {
  const u = used < MB ? `${Math.max(0.1, used / MB).toFixed(1)} MB` : `${(used / MB).toFixed(1)} MB`;
  const q = `${Math.round(quota / MB)} MB`;
  return `${used === 0 ? "0 MB" : u} / ${q}`;
}

function Svg({ node }: { readonly node: SvgNode }): ReactNode {
  const props: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.attrs)) {
    if (k === "class") props.className = v;
    else if (k.startsWith("aria-") || k.startsWith("data-") || k === "xmlns") props[k] = v;
    else props[k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
  }
  return createElement(
    node.tag,
    props,
    ...node.kids.map((kid, i) =>
      createElement(Svg, {
        key: i,
        node: kid,
      }),
    ),
  );
}

interface Open {
  readonly ask: SheetAsk;
  readonly done: (answer: Answer) => void;
}

export function Sheets({ open, env }: { readonly open: Open | null; readonly env: Env }): ReactNode {
  if (!open) return null;
  const { ask, done } = open;
  switch (ask.kind) {
    case "yesNo":
      return (
        <AlertDialog
          open
          onOpenChange={(on) => {
            if (!on) done(false);
          }}
          title={ask.title}
          {...(ask.body ? { description: ask.body } : {})}
          cancelLabel={env.t("Cancel")}
          actionLabel={ask.yes}
          {...(ask.danger ? { danger: true } : {})}
          onAction={() => done(true)}
        />
      );
    case "drop":
      return (
        <AlertDialog
          open
          onOpenChange={(on) => {
            if (!on) done(false);
          }}
          title={env.t("Delete “{title}”?", { title: ask.title || env.t("Untitled", { $ctx: "When no title is set" }) })}
          description={
            ask.below > 0
              ? env.t("Its {n, plural, one {# subpage} other {# subpages}} will also be deleted (undoable).", { n: ask.below })
              : env.t("The page’s contents will also be deleted (undoable).")
          }
          cancelLabel={env.t("Cancel")}
          actionLabel={env.t("Delete")}
          danger
          onAction={() => done(true)}
        />
      );
    case "card":
      return <CardSheet env={env} mode={ask.mode ?? "publish"} done={done} />;
    case "featured":
      return <FeaturedSheet env={env} done={done} />;
    case "history":
      return <History env={env} done={done} />;
    case "export":
      return <Export env={env} done={done} pageId={ask.pageId} />;
    case "url":
      return <AskUrl env={env} done={done} title={ask.title} ph={ask.ph} was={ask.was} />;
    case "video":
      return <AskVideo env={env} done={done} />;
  }
}

interface Common {
  readonly env: Env;
  readonly done: (answer: Answer) => void;
}

function Paper({
  title,
  done,
  children,
}: {
  readonly title: string;
  readonly done: (answer: Answer) => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) done(null);
      }}
      title={title}
      closeLabel={title}
      closable
    >
      {children}
    </Sheet>
  );
}

function CardSheet({ env, mode, done }: Common & { readonly mode: "publish" | "share" | "static" }): ReactNode {
  const { face, g, draft: d, t, toast, ask } = env;
  const [busy, setBusy] = useState(false);
  const [nameOk, setNameOk] = useState(!!g.handle);
  const [justPublished, setJustPublished] = useState(false);
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState<SvgNode | null>(null);
  const before = useRef<(() => Promise<void>) | null>(null);

  const live = !!g.shown.kind && !g.shown.off;
  const dirty = g.shown.kind !== "garden" || g.shown.off || d.rev !== (d.pubRev ?? 0) || g.cardChanged;
  const isStaticConfirm = mode === "static";
  const showPublishBtn = isStaticConfirm || (mode !== "share" && (!live || dirty) && !justPublished);
  const address = addressOf(g);
  const fullUrl = g.handle ? `${face.origin}${address}` : "";

  useEffect(() => {
    let alive = true;
    if (!fullUrl) {
      setCode(null);
      return undefined;
    }
    void face.qr(fullUrl).then((svg) => {
      if (alive) setCode(svg);
    });
    return () => {
      alive = false;
    };
  }, [face, fullUrl]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const doPublish = async (): Promise<void> => {
    setBusy(true);
    try {
      await before.current?.();
    } catch {
      setBusy(false);
      return;
    }
    if (isStaticConfirm) {
      setBusy(false);
      done(true);
      return;
    }
    let result: Awaited<ReturnType<GardenFace["publish"]>>;
    try {
      result = await face.publish();
    } catch (err) {
      setBusy(false);
      toast(said(err), true);
      return;
    }
    if (result.status === "partial") toast(t("not fully uploaded"), true);
    setBusy(false);
    setJustPublished(true);
  };

  const doCopy = async (): Promise<void> => {
    if (!fullUrl) return;
    try {
      await face.copy(fullUrl);
      setCopied(true);
    } catch {
      toast(t("Couldn’t copy."), true);
    }
  };

  const doUnpublish = async (): Promise<void> => {
    const ok = await ask({
      kind: "yesNo",
      title: t("Unpublish your garden?"),
      body: t("It’s removed from the gallery and others can’t open it. Your draft and version history are kept."),
      yes: t("Unpublish"),
      danger: true,
    });
    if (!ok) return;
    try {
      await face.unpublish();
      toast(t("Unpublished"));
      done(null);
    } catch (err) {
      toast(said(err), true);
    }
  };

  const sheetTitle = justPublished ? t("Published") : showPublishBtn ? t("Publish Garden") : t("Garden Card");

  const space = g.space;
  const pct = space && space.quota > 0 ? Math.min(100, Math.round((space.used / space.quota) * 100)) : 0;

  return (
    <Paper title={sheetTitle} done={done}>
      <div className="dr-card-sheet">
        <NameRow
          name={g.handle}
          me={g.me}
          host={face.host}
          resolve={face.resolve}
          takeName={face.takeName}
          t={t}
          valid={setNameOk}
          ready={(fn) => {
            before.current = fn;
          }}
        />

        {fullUrl ? (
          <div className="dr-qr-card">
            {code ? (
              <div className="dr-qr-well" role="img" aria-label={fullUrl}>
                <Svg node={code} />
              </div>
            ) : null}
            <div className="dr-url-row">
              <span className="dr-url-text" title={fullUrl}>
                {face.host}
                {address}
              </span>
              <button
                type="button"
                className="dr-icon-btn"
                aria-label={copied ? t("Copied") : t("Copy Link")}
                onClick={() => void doCopy()}
              >
                {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              </button>
              <a className="dr-icon-btn" href={fullUrl} target="_blank" rel="noopener" aria-label={t("Open Page")}>
                <ExternalLink size={15} aria-hidden="true" />
              </a>
              {face.canShare ? (
                <button
                  type="button"
                  className="dr-icon-btn"
                  aria-label={t("Share")}
                  onClick={() => void face.share(fullUrl).catch(() => {})}
                >
                  <Share2 size={15} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {space ? (
          <div className="dr-quota">
            <div className="dr-quota-head">
              <span>{t("Storage", { $ctx: "storage quota heading" })}</span>
              <span className="dr-quota-mono">{formatSpace(space.used, space.quota)}</span>
            </div>
            <div className="dr-quota-track" aria-hidden="true">
              <div className="dr-quota-fill" style={{ width: `${pct}%` }} />
            </div>
            {!space.resident ? (
              <p className="dr-quota-note">{t("Visitors get 10 MB. When you become a resident, it grows to 200 MB automatically.")}</p>
            ) : null}
          </div>
        ) : null}

        {showPublishBtn ? (
          <p className="dr-card-note">
            {isStaticConfirm && live && g.shown.kind === "garden"
              ? t("Publishing switches your public page to this static webpage. Your written version stays in history.")
              : !isStaticConfirm && live && g.shown.kind === "static"
                ? t("Publishing switches your public page to your written garden. Your static webpage stays in history.")
                : t("Once published, it appears in the Garden gallery and is open to anyone with the link.")}
          </p>
        ) : null}

        <div className="dr-card-actions">
          {showPublishBtn ? (
            <button type="button" className="dr-pub-btn" disabled={busy || (!g.handle && !nameOk)} onClick={() => void doPublish()}>
              {busy ? t("Publishing…") : live ? t("Publish Update") : t("Publish Now")}
            </button>
          ) : (
            <button type="button" className="dr-pub-btn" onClick={() => done(null)}>
              {t("Done")}
            </button>
          )}
          {live && !isStaticConfirm ? (
            <button type="button" className="dr-danger-link" onClick={() => void doUnpublish()}>
              {t("Unpublish Garden")}
            </button>
          ) : null}
        </div>
      </div>
    </Paper>
  );
}

function History({ env, done }: Common): ReactNode {
  const { face, g, t, toast, ask } = env;
  const restore = async (v: Version): Promise<void> => {
    if (v.kind === "static") {
      const ok = await ask({
        kind: "yesNo",
        title: t("Make this version public again?"),
        body: t("This static webpage version becomes the one shown publicly."),
        yes: t("Make Public"),
      });
      if (!ok) return;
      try {
        await face.reshow(v.id);
        toast(t("Public again"));
        done(null);
      } catch (err) {
        toast(said(err), true);
      }
      return;
    }
    const ok = await ask({
      kind: "yesNo",
      title: t("Restore this version?"),
      body: t("Restoring replaces your current draft. Publish again to make it live."),
      yes: t("Restore"),
    });
    if (!ok) return;
    if (await face.restoreVersion(v.id)) {
      done(null);
      toast(t("Restored to draft. Choose Publish to make it live."));
    } else {
      toast(t("Couldn’t find the content for this version."), true);
    }
  };
  return (
    <Paper title={t("Version History")} done={done}>
      {g.versions.length === 0 ? (
        <p className="dr-sheet-meta">{t("No published versions yet")}</p>
      ) : (
        <ul className="dr-versions">
          {g.versions.map((v) => (
            <li key={v.id}>
              <div className="dr-ver-meta">
                <span className="dr-ver-title">{v.off ? t("Unpublished") : v.title || GARDEN(t)}</span>
                <span className="dr-ver-time">{day(v.at)}</span>
              </div>
              {v.off ? null : (
                <div className="dr-ver-acts">
                  {g.handle ? (
                    <a className="dr-ver-link" href={`${face.origin}${addressOf(g)}?v=${v.id}`} target="_blank" rel="noopener">
                      {t("View")}
                    </a>
                  ) : null}
                  {v.kind === "static" && env.closed ? null : (
                    <button type="button" className="dr-ver-link" onClick={() => void restore(v)}>
                      {v.kind === "static" ? t("Make Public") : t("Restore")}
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Paper>
  );
}

function Export({ env, done, pageId }: Common & { readonly pageId: string }): ReactNode {
  const { face, g, draft: d, t, toast } = env;
  const page = pageOf(d, pageId);
  const [busy, setBusy] = useState(false);
  const untitled = t("Untitled", { $ctx: "When no title is set" });
  const baseName = (d.profile.name || GARDEN(t)).replace(/[/\\:*?"<>|]/g, "_");
  const html = async (): Promise<void> => {
    setBusy(true);
    try {
      const files: Record<string, string> = {};
      for (const [cid, mime] of g.types) {
        if (!mime.startsWith("image/")) continue;
        const url = await face.dataUrl(cid, mime);
        if (url) files[cid] = url;
      }
      const out = g.pub
        ? await exportReading(g.pub, { t, me: g.me, img: (cid) => files[cid] ?? "" })
        : await gardenFile(d, { proofs: g.proofs, t });
      const bytes = new TextEncoder().encode(out).byteLength;
      if (bytes > FILE_BIG) toast(t("Exported, though the file is large ({mb} MB).", { mb: (bytes / 1048576).toFixed(1) }));
      face.download(`${baseName}-${stamp()}.html`, out, "text/html;charset=utf-8");
      done(null);
    } catch (e) {
      toast(said(e), true);
      setBusy(false);
    }
  };
  const txt = (body: string, suffix: string): void => {
    face.download(`${baseName}${suffix}.txt`, body, "text/plain;charset=utf-8");
    done(null);
  };
  return (
    <Paper title={t("Export")} done={done}>
      <div className="dr-export-list">
        <button type="button" className="dr-export-item" disabled={busy} onClick={() => void html()}>
          <b>{busy ? t("Exporting…") : t("Export Full Garden (.html)")}</b>
          <span>{t("A single file that opens in any browser and can be imported again")}</span>
        </button>
        {page ? (
          <button type="button" className="dr-export-item" onClick={() => txt(pageText(d, pageId, untitled), "")}>
            <b>{t("Export This Page as Text (.txt)")}</b>
            <span>{t("Text only")}</span>
          </button>
        ) : null}
        <button type="button" className="dr-export-item" onClick={() => txt(siteText(d, untitled), `-${stamp()}`)}>
          <b>{t("Export All Pages as Text (.txt)")}</b>
          <span>{t("Combined in page order")}</span>
        </button>
      </div>
    </Paper>
  );
}

function AskUrl({ env, done, title, ph, was }: Common & { readonly title: string; readonly ph: string; readonly was: string }): ReactNode {
  const { t } = env;
  const [val, setVal] = useState(was);
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const submit = (): void => {
    const u = contactHref(val);
    if (!u) {
      setBad(true);
      input.current?.focus();
      return;
    }
    done(u);
  };
  return (
    <Paper title={title} done={() => done(null)}>
      <form
        className="dr-form-sheet"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          type="text"
          className="dr-input"
          placeholder={ph}
          value={val}
          onChange={(e) => {
            setVal(e.target.value);
            setBad(false);
          }}
        />
        {bad ? (
          <p className="dr-form-err" role="alert">
            {t("Enter an email address or a valid link.")}
          </p>
        ) : null}
        <div className="dr-form-actions">
          {was ? (
            <button type="button" className="dr-ver-link" onClick={() => done("")}>
              {t("Remove Link")}
            </button>
          ) : null}
          <button type="button" className="dr-btn" onClick={() => done(null)}>
            {t("Cancel")}
          </button>
          <button type="submit" className="dr-pub-btn">
            {t("OK")}
          </button>
        </div>
      </form>
    </Paper>
  );
}

function AskVideo({ env, done }: Common): ReactNode {
  const { t } = env;
  const [val, setVal] = useState("");
  const [bad, setBad] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const submit = (): void => {
    const u = cleanHref(val);
    if (!/^https?:/i.test(u)) {
      setBad(true);
      input.current?.focus();
      return;
    }
    done(u);
  };
  return (
    <Paper title={t("Videos")} done={() => done(null)}>
      <form
        className="dr-form-sheet"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          type="url"
          className="dr-input"
          placeholder={t("Paste a YouTube, Bilibili or Vimeo link")}
          value={val}
          onChange={(e) => {
            setVal(e.target.value);
            setBad(false);
          }}
        />
        {bad ? (
          <p className="dr-form-err" role="alert">
            {t("Enter a video link that starts with https://.")}
          </p>
        ) : null}
        <div className="dr-form-actions">
          <button type="button" className="dr-btn" onClick={() => file.current?.click()}>
            {t("Upload Video")}
          </button>
          <input
            ref={file}
            type="file"
            accept="video/mp4,video/webm"
            hidden
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) done({ file: f });
            }}
          />
          <button type="submit" className="dr-pub-btn">
            {t("Insert")}
          </button>
        </div>
      </form>
    </Paper>
  );
}

function FeaturedSheet({ env, done }: Common): ReactNode {
  const { face, g, t, toast } = env;
  const [picked, setPicked] = useState<string[]>(() => [...g.featuredHandles]);
  const [saving, setSaving] = useState(false);

  const toggle = (handle: string): void => {
    const lower = handle.toLowerCase();
    setPicked((cur) => (cur.includes(lower) ? cur.filter((x) => x !== lower) : [...cur, lower]));
  };

  const move = (idx: number, dir: -1 | 1): void => {
    setPicked((cur) => {
      const target = idx + dir;
      if (target < 0 || target >= cur.length) return cur;
      const copy = [...cur];
      const item = copy[idx];
      const other = copy[target];
      if (item === undefined || other === undefined) return cur;
      copy[idx] = other;
      copy[target] = item;
      return copy;
    });
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      await face.setFeatured(picked);
      toast(t("Featured gardens updated."));
      done(true);
    } catch (err) {
      toast(said(err), true);
      setSaving(false);
    }
  };

  const orderedExhibits = [...g.exhibits].sort((a, b) => {
    const ia = picked.indexOf(a.handle.toLowerCase());
    const ib = picked.indexOf(b.handle.toLowerCase());
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return b.at - a.at;
  });

  return (
    <Paper title={t("Featured Gardens")} done={done}>
      <div className="dr-form-sheet">
        <p className="gs-sec-hint">{t("Selected gardens appear first in the hall with a Featured badge.")}</p>
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "340px", overflowY: "auto" }}>
          {orderedExhibits.map((ex) => {
            const lower = ex.handle.toLowerCase();
            const idx = picked.indexOf(lower);
            const isFeat = idx >= 0;
            return (
              <div key={ex.owner} className="gs-mod-card">
                <div className="gs-mod-top">
                  <div>
                    <strong className="gs-mod-title">{ex.name}</strong>
                    <span className="gs-mod-sub" style={{ marginLeft: "6px" }}>
                      @{ex.handle}
                    </span>
                  </div>
                  <div className="gs-chip-row">
                    {isFeat ? (
                      <>
                        <button
                          type="button"
                          className="gs-mini-btn"
                          aria-label={t("Move Up")}
                          disabled={idx === 0}
                          onClick={() => move(idx, -1)}
                        >
                          <ArrowUp size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="gs-mini-btn"
                          aria-label={t("Move Down")}
                          disabled={idx === picked.length - 1}
                          onClick={() => move(idx, 1)}
                        >
                          <ArrowDown size={12} aria-hidden="true" />
                        </button>
                      </>
                    ) : null}
                    <button type="button" className={`gs-mini-btn${isFeat ? " on" : ""}`} onClick={() => toggle(ex.handle)}>
                      <Star size={11} aria-hidden="true" />
                      <span>{isFeat ? t("Featured") : t("Feature")}</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="dr-form-actions">
          <button type="button" className="dr-btn" onClick={() => done(null)}>
            {t("Cancel")}
          </button>
          <button type="button" className="dr-pub-btn" disabled={saving} onClick={() => void save()}>
            {saving ? t("Saving…") : t("Save Featured")}
          </button>
        </div>
      </div>
    </Paper>
  );
}
