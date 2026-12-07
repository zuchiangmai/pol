import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import type { Block } from "../model.ts";
import { composingKey, KIND, P, PROOF_NONE, useMedia } from "./editor-meta.tsx";
import type { Ops } from "./editor-ops.ts";
import { Eye } from "./icons.tsx";
import * as D from "./lib/blocks.ts";
import { brandOf } from "./lib/brands.ts";
import { focused, insertPlain, markEmpty } from "./lib/tiptap-inline.ts";
import { BrandIcon, Proof } from "./site.tsx";
import type { Env, T } from "./store.ts";

export function Plain({
  value,
  onChange,
  onEnter,
  onKey,
  ph,
  max = 0,
  className,
  t,
}: {
  readonly value: string;
  readonly onChange: (v: string) => void;
  readonly onEnter?: () => void;
  readonly onKey?: (e: KeyboardEvent<HTMLDivElement>) => void;
  readonly ph: string;
  readonly max?: number;
  readonly className: string;
  readonly t: T;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const typed = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.textContent !== value && (focused() !== el || typed.current !== value)) el.textContent = value;
    markEmpty(el);
  }, [value]);
  const input = (): void => {
    const el = ref.current;
    if (!el) return;
    markEmpty(el);
    if (composing.current) return;
    let v = (el.textContent ?? "").replace(/\n/g, " ");
    if (max && v.length > max) {
      v = v.slice(0, max);
      el.textContent = v;
    }
    typed.current = v;
    onChange(v);
  };
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <div
      ref={ref}
      className={className}
      data-ph={ph}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-label={ph || t("Cell", { $ctx: "One cell in a table" })}
      onInput={input}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        input();
      }}
      onKeyDown={(e) => {
        if (composingKey(e) || composing.current) return;
        if (e.key === "Enter") {
          e.preventDefault();
          onEnter?.();
        } else if (e.key === "Escape") {
          e.preventDefault();
          ref.current?.blur();
        } else onKey?.(e);
      }}
      onPaste={(e) => {
        e.preventDefault();
        insertPlain(ref.current, e.clipboardData.getData("text/plain") || "");
      }}
    />
  );
}

export function ImageBlock({ b, env, ops }: { readonly b: Block; readonly env: Env; readonly ops: Ops }): ReactNode {
  const p = P(b);
  return p.src ? (
    <ImageView b={b} src={String(p.src)} env={env} ops={ops} />
  ) : (
    <MediaImage b={b} media={String(p.media ?? "")} env={env} ops={ops} />
  );
}
function MediaImage({
  b,
  media,
  env,
  ops,
}: {
  readonly b: Block;
  readonly media: string;
  readonly env: Env;
  readonly ops: Ops;
}): ReactNode {
  return <ImageView b={b} src={useMedia(env, media)} env={env} ops={ops} />;
}
function ImageView({ b, src, env, ops }: { readonly b: Block; readonly src: string; readonly env: Env; readonly ops: Ops }): ReactNode {
  const { t } = env;
  const p = P(b);
  return (
    <figure className="dr-img">
      {src ? (
        <img src={src} width={p.w || undefined} height={p.h || undefined} alt={p.caption || ""} draggable={false} />
      ) : (
        <div className="dr-miss">{t("Missing image")}</div>
      )}
      <Plain
        className="dr-cap"
        value={p.caption || ""}
        ph={t("Caption", { $ctx: "Caption under an image" })}
        max={D.LIMIT.caption}
        t={t}
        onChange={(v) => ops.set(b.id, { props: { ...p, caption: v } }, `c:${b.id}`)}
        onEnter={() => ops.insert(b.id, [D.para()])}
      />
    </figure>
  );
}

export function Video({ url, t }: { readonly url: string; readonly t: T }): ReactNode {
  const v = D.videoEmbed(url);
  if (!v)
    return (
      <a className="dr-vlink" href={url} target="_blank" rel="noopener noreferrer nofollow">
        {url}
      </a>
    );
  if (v.kind === "file")
    // biome-ignore lint/a11y/useMediaCaption: a video a person put in their site has no captions to give; kept as the page drew it before the rewrite (test/screens/)
    return <video className="dr-video" src={v.src} controls preload="none" playsInline />;
  return (
    <div className="dr-video">
      <iframe
        src={v.src}
        title={t("Video", { $ctx: "Block type" })}
        loading="lazy"
        allow="fullscreen; picture-in-picture; encrypted-media"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}

export function OwnVideo({ env, media }: { readonly env: Env; readonly media: string }): ReactNode {
  const src = useMedia(env, media);
  return src ? (
    // biome-ignore lint/a11y/useMediaCaption: a video a person put in their site has no captions to give; kept as the page drew it before the rewrite (test/screens/)
    <video className="dr-video" src={src} controls preload="metadata" playsInline />
  ) : (
    <div className="dr-miss">{env.t("Video", { $ctx: "Block type" })}</div>
  );
}

export function BookmarkBlock({ b, env, ops }: { readonly b: Block; readonly env: Env; readonly ops: Ops }): ReactNode {
  const p = P(b);
  return p.src || !p.media ? (
    <BookmarkView b={b} src={String(p.src ?? "")} env={env} ops={ops} />
  ) : (
    <MediaBookmark b={b} media={String(p.media)} env={env} ops={ops} />
  );
}
function MediaBookmark({
  b,
  media,
  env,
  ops,
}: {
  readonly b: Block;
  readonly media: string;
  readonly env: Env;
  readonly ops: Ops;
}): ReactNode {
  return <BookmarkView b={b} src={useMedia(env, media)} env={env} ops={ops} />;
}
function BookmarkView({ b, src, env, ops }: { readonly b: Block; readonly src: string; readonly env: Env; readonly ops: Ops }): ReactNode {
  const { t, g } = env;
  const p = P(b);
  let host = String(p.url);
  try {
    const u = new URL(p.url);
    host = u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : "");
  } catch {}
  const br = brandOf(p.url, t);
  const foot = br
    ? [br.name, p.title && br.handle ? br.handle : ""].filter(Boolean).join(" · ")
    : p.site && p.site !== p.title
      ? `${p.site} · ${host}`
      : host;
  return (
    <div className={`dr-bookmark${br ? " dr-brand" : ""}${g.looking.has(b.id) ? " busy" : ""}`}>
      {br ? (
        <span style={{ display: "contents" }}>
          <BrandIcon b={br} />
        </span>
      ) : null}
      <div className="dr-bm-text">
        <Plain
          className="dr-bm-title"
          value={p.title || ""}
          ph={br ? br.handle || br.name : host}
          max={D.LIMIT.title}
          t={t}
          onChange={(v) => ops.set(b.id, { props: { ...p, title: v } }, `bm:${b.id}`)}
          onEnter={() => ops.insert(b.id, [D.para()])}
        />
        {p.desc ? (
          <Plain
            className="dr-bm-desc"
            value={p.desc}
            ph=""
            max={D.LIMIT.desc}
            t={t}
            onChange={(v) => ops.set(b.id, { props: { ...p, desc: v } }, `bd:${b.id}`)}
            onEnter={() => ops.insert(b.id, [D.para()])}
          />
        ) : null}
        <span className="dr-bm-host">{foot}</span>
      </div>
      {src ? (
        <span className="dr-bm-pic">
          <img src={src} width={p.w || undefined} height={p.h || undefined} alt="" draggable={false} />
        </span>
      ) : null}
    </div>
  );
}

export function TableBlock({ b, ops, t }: { readonly b: Block; readonly ops: Ops; readonly t: T }): ReactNode {
  const { rows, head } = P(b) as { rows: string[][]; head?: boolean };
  const cell = (i: number, j: number) => (v: string) =>
    ops.table(
      b.id,
      (p) => ({ rows: p.rows.map((r: string[], x: number) => (x === i ? r.map((c, y) => (y === j ? v.slice(0, D.LIMIT.cell) : c)) : r)) }),
      `cell:${b.id}:${i}:${j}`,
    );
  const tableRows = rows.map((r, rowNum) => ({
    key: `r${rowNum}`,
    rowNum,
    cells: r.map((c, colNum) => ({ key: `c${colNum}`, colNum, value: c })),
  }));
  return (
    <div className="dr-table">
      <table>
        <tbody>
          {tableRows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((c) => {
                const C = head && row.rowNum === 0 ? "th" : "td";
                return (
                  <C key={c.key}>
                    <Plain className="dr-cell" value={c.value} ph="" t={t} onChange={cell(row.rowNum, c.colNum)} onEnter={() => {}} />
                  </C>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProofBlock({ type, env }: { readonly type: string; readonly env: Env }): ReactNode {
  const { t, g } = env;
  const hint = t("After you publish, anyone with the link can see it.");
  const proofList = g.proofs[type as keyof typeof g.proofs];
  const shown = Array.isArray(proofList) && proofList.length > 0;
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <div
      className="dr-proofblock"
      onClick={(e) => {
        if ((e.target as Element).closest("a")) e.preventDefault();
      }}
    >
      <div className="dr-proofhead">
        <b>{KIND(t)[type]}</b>
        <span className="dr-proofeye" role="img" aria-label={hint} title={hint}>
          <Eye />
        </span>
      </div>
      {shown ? (
        <div>
          <Proof type={type} proofs={g.proofs} t={t} />
        </div>
      ) : (
        <p className="dr-proofnone">{PROOF_NONE(t)[type]}</p>
      )}
    </div>
  );
}
