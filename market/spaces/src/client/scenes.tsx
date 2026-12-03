import { type SpaceCategory, spaceCategoryOf } from "@pol/app-kit";
import { type ReactNode, useState } from "react";
import type { CitySpace, SpacePhoto } from "../model.ts";

function SpaceArchitecturalScene({ category }: { readonly category: SpaceCategory }): ReactNode {
  if (category === "studio") {
    return (
      <svg className="sp-scene" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="400" height="250" fill="var(--sp-scene-bg)" />
        <circle cx="310" cy="64" r="96" fill="var(--sp-scene-warm)" />
        <g stroke="var(--sp-scene-line)" strokeWidth="2">
          <line x1="36" y1="24" x2="36" y2="210" />
          <line x1="56" y1="24" x2="56" y2="210" />
          <line x1="76" y1="24" x2="76" y2="210" />
          <line x1="96" y1="24" x2="96" y2="210" />
          <line x1="116" y1="24" x2="116" y2="210" />
          <line x1="136" y1="24" x2="136" y2="210" />
        </g>
        <rect x="176" y="48" width="176" height="110" rx="14" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
        <path d="M196 106 Q218 76 240 106 T284 106 T328 106" fill="none" stroke="var(--sp-scene-accent)" strokeWidth="2.5" />
        <rect x="128" y="182" width="224" height="14" rx="7" fill="var(--sp-scene-ink)" />
        <rect x="218" y="132" width="16" height="34" rx="8" fill="var(--sp-scene-ink)" />
        <line x1="226" y1="166" x2="226" y2="182" stroke="var(--sp-scene-ink)" strokeWidth="3" />
      </svg>
    );
  }
  if (category === "venue") {
    return (
      <svg className="sp-scene" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="400" height="250" fill="var(--sp-scene-bg)" />
        <circle cx="96" cy="58" r="110" fill="var(--sp-scene-cool)" />
        <path d="M74 214 V104 A54 54 0 0 1 182 104 V214 Z" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
        <path d="M214 214 V104 A54 54 0 0 1 322 104 V214 Z" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
        <rect x="112" y="146" width="32" height="68" rx="4" fill="var(--sp-scene-warm)" />
        <circle cx="128" cy="126" r="13" fill="var(--sp-scene-accent)" />
        <line x1="40" y1="214" x2="360" y2="214" stroke="var(--sp-scene-line)" strokeWidth="2" />
      </svg>
    );
  }
  if (category === "booth") {
    return (
      <svg className="sp-scene" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="400" height="250" fill="var(--sp-scene-bg)" />
        <circle cx="200" cy="70" r="92" fill="var(--sp-scene-cool)" />
        <rect x="132" y="34" width="136" height="184" rx="18" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" strokeWidth="2" />
        <rect x="148" y="50" width="104" height="122" rx="10" fill="var(--sp-scene-bg)" stroke="var(--sp-scene-line)" />
        <line x1="158" y1="142" x2="242" y2="142" stroke="var(--sp-scene-ink)" strokeWidth="4" strokeLinecap="round" />
        <circle cx="200" cy="74" r="8" fill="var(--sp-scene-warm)" />
      </svg>
    );
  }
  if (category === "coliving") {
    return (
      <svg className="sp-scene" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="400" height="250" fill="var(--sp-scene-bg)" />
        <circle cx="306" cy="68" r="76" fill="var(--sp-scene-warm)" />
        <path d="M58 132 L200 58 L342 132 Z" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" strokeWidth="2" />
        <rect x="92" y="132" width="216" height="84" rx="6" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
        <rect x="172" y="154" width="56" height="62" rx="28" fill="var(--sp-scene-warm)" />
      </svg>
    );
  }
  if (category === "commons") {
    return (
      <svg className="sp-scene" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="400" height="250" fill="var(--sp-scene-bg)" />
        <circle cx="110" cy="68" r="98" fill="var(--sp-scene-cool)" />
        <circle cx="308" cy="176" r="84" fill="var(--sp-scene-warm)" />
        <rect x="76" y="152" width="248" height="16" rx="8" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
        <line x1="112" y1="168" x2="112" y2="210" stroke="var(--sp-scene-line)" strokeWidth="3" />
        <line x1="288" y1="168" x2="288" y2="210" stroke="var(--sp-scene-line)" strokeWidth="3" />
        <circle cx="96" cy="118" r="24" fill="var(--sp-scene-accent)" opacity="0.32" />
        <circle cx="308" cy="112" r="30" fill="var(--sp-scene-accent)" opacity="0.24" />
      </svg>
    );
  }
  return (
    <svg className="sp-scene" viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="400" height="250" fill="var(--sp-scene-bg)" />
      <circle cx="200" cy="54" r="96" fill="var(--sp-scene-warm)" />
      <line x1="200" y1="0" x2="200" y2="66" stroke="var(--sp-scene-line)" strokeWidth="2" />
      <path d="M168 84 Q200 54 232 84 Z" fill="var(--sp-scene-ink)" />
      <rect x="88" y="162" width="224" height="14" rx="7" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
      <rect x="122" y="140" width="32" height="22" rx="6" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
      <rect x="184" y="140" width="32" height="22" rx="6" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
      <rect x="246" y="140" width="32" height="22" rx="6" fill="var(--sp-scene-panel)" stroke="var(--sp-scene-line)" />
    </svg>
  );
}

function ResolvedPhotoImg({
  photo,
  alt,
  useFile,
  fallbackCategory,
}: {
  readonly photo: SpacePhoto;
  readonly alt: string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly fallbackCategory: SpaceCategory;
}): ReactNode {
  const src = useFile(photo.cid, photo.mime);
  if (!src) return <SpaceArchitecturalScene category={fallbackCategory} />;
  return <img className="sp-photo-img" src={src} alt={alt} loading="lazy" />;
}

/** Renders a space's uploaded real photo gallery or its calm architectural fallback scene. */
export function SpaceVisual({
  space,
  useFile,
  interactive = false,
  prevLabel,
  nextLabel,
}: {
  readonly space: CitySpace;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly interactive?: boolean;
  readonly prevLabel: string;
  readonly nextLabel: string;
}): ReactNode {
  const photos = space.photos ?? [];
  const [idx, setIdx] = useState(0);
  const category = spaceCategoryOf(space);
  const safeIdx = photos.length > 0 ? idx % photos.length : 0;
  const current = photos[safeIdx];

  return (
    <div className="sp-visual">
      {current ? (
        <ResolvedPhotoImg photo={current} alt={current.caption || space.name} useFile={useFile} fallbackCategory={category} />
      ) : (
        <SpaceArchitecturalScene category={category} />
      )}
      {interactive && photos.length > 1 ? (
        <div className="sp-gallery-nav">
          <button
            type="button"
            className="sp-gal-btn"
            aria-label={prevLabel}
            onClick={(e) => {
              e.stopPropagation();
              setIdx((v) => (v - 1 + photos.length) % photos.length);
            }}
          >
            ‹
          </button>
          <span className="sp-gal-dots">
            {photos.map((p, i) => (
              <span key={p.cid + String(i)} className={i === safeIdx ? "sp-gal-dot on" : "sp-gal-dot"} />
            ))}
          </span>
          <button
            type="button"
            className="sp-gal-btn"
            aria-label={nextLabel}
            onClick={(e) => {
              e.stopPropagation();
              setIdx((v) => (v + 1) % photos.length);
            }}
          >
            ›
          </button>
        </div>
      ) : photos.length > 1 ? (
        <span className="sp-gal-count">{`1/${photos.length}`}</span>
      ) : null}
      {interactive && current?.caption ? <span className="sp-photo-caption">{current.caption}</span> : null}
    </div>
  );
}
