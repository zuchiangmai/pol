import { type CheckedIcon, type CheckedQr, type CheckedSigil, iconHref, qrFigure, sigilFigure, sigilSize } from "@pol/contract/view";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import "@pol/ui-theme/tokens.css";
import "./avatar.css";

export interface IconProps {
  /** One of the page's icons (a-…, i-…) or pictures (p-…), such as "i-left". */
  readonly name: string;
  readonly className?: string;
}

/** An icon or a picture from the page's sprite; a name of another form throws a RenderError. */
export function Icon({ name, className }: IconProps): ReactElement {
  return drawIcon({ kind: "icon", href: iconHref(name), class: className });
}

export interface QrProps {
  /** The text it encodes. */
  readonly value: string;
  readonly className?: string;
}

/** A QR code of `value`; text too long for one throws a RenderError. */
export function Qr({ value, className }: QrProps): ReactElement {
  const figure = useMemo(() => qrFigure(value), [value]);
  return drawQr({ kind: "qr", class: className, figure });
}

export interface SigilProps {
  /** Whose mark it is: their DID. */
  readonly value: string;
  /** Its width and height in pixels; 36 when not given. */
  readonly size?: number;
  readonly className?: string;
}

/** V0.2's mark of an identity: the same person looks the same everywhere. */
export function Sigil({ value, size, className }: SigilProps): ReactElement {
  const figure = useMemo(() => sigilFigure(value), [value]);
  return drawSigil({
    kind: "sigil",
    class: className === undefined ? "sigil" : `sigil ${className}`,
    size: sigilSize(size),
    figure,
  });
}

export function drawIcon(icon: CheckedIcon): ReactElement {
  return (
    <svg className={icon.class} aria-hidden="true">
      <use href={icon.href} />
    </svg>
  );
}

export function drawQr(qr: CheckedQr): ReactElement {
  const { size, path } = qr.figure;
  const scale = Math.max(4, Math.floor(285 / size));
  const px = size * scale;
  return (
    <svg className={qr.class} width={px} height={px} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="QR">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export function drawSigil(sigil: CheckedSigil): ReactElement {
  const { ground, ink, cells } = sigil.figure;
  return (
    <svg className={sigil.class} viewBox="-1 -1 7 7" width={sigil.size} height={sigil.size} aria-hidden="true">
      <rect x="-1" y="-1" width="7" height="7" rx="1.2" fill={ground} />
      <g fill={ink} shapeRendering="crispEdges">
        {cells.map(([x, y]) => (
          <rect key={`${x},${y}`} x={x} y={y} width={1} height={1} />
        ))}
      </g>
    </svg>
  );
}

/** Props for rendering a person's card avatar with automatic fallback to their geometric `Sigil`. */
export interface PersonAvatarProps {
  readonly did: string;
  readonly avatar:
    | { readonly style: string; readonly seed: string }
    | { readonly file: { readonly hash: string; readonly mime: string } }
    | undefined;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly size?: number;
  readonly className?: string;
}

function DrawnPersonAvatar({
  did,
  style,
  seed,
  size,
  className,
}: {
  readonly did: string;
  readonly style: string;
  readonly seed: string;
  readonly size: number;
  readonly className?: string;
}): ReactElement {
  const [src, setSrc] = useState<string | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void import("./avatar-art.ts").then(
      (art) => {
        if (alive) setSrc(art.avatarSrc({ style, seed }, did, () => ""));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [did, style, seed]);
  if (!src) return <Sigil value={did} size={size} {...(className ? { className } : {})} />;
  return <img className={className ? `ui-avatar ${className}` : "ui-avatar"} src={src} alt="" width={size} height={size} />;
}

/** Renders a person's uploaded or drawn avatar when available, falling back to `Sigil` without eagerly bundling DiceBear. */
export function PersonAvatar({ did, avatar, useFile, size = 64, className }: PersonAvatarProps): ReactElement {
  const file = avatar && "file" in avatar ? avatar.file : undefined;
  const src = useFile(file ? file.hash : "", file ? file.mime : "image/png");
  if (file) {
    if (src) {
      return <img className={className ? `ui-avatar ${className}` : "ui-avatar"} src={src} alt="" width={size} height={size} />;
    }
    return <Sigil value={did} size={size} {...(className ? { className } : {})} />;
  }
  if (avatar && "style" in avatar) {
    return <DrawnPersonAvatar did={did} style={avatar.style} seed={avatar.seed} size={size} {...(className ? { className } : {})} />;
  }
  return <Sigil value={did} size={size} {...(className ? { className } : {})} />;
}
