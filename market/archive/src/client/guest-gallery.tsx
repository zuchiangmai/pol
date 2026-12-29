import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText, X } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { T } from "./store.ts";
import "./guest-gallery.css";

interface GalleryItem {
  readonly title: string;
  readonly href: string;
  readonly photo?: string;
  readonly preview?: string;
}

export interface GuestGalleryData {
  readonly event: string;
  readonly uploadHref: string;
  readonly title: string;
  readonly items: readonly GalleryItem[];
}

interface GalleryProps {
  readonly gallery: GuestGalleryData;
  readonly action: ReactNode;
  readonly children?: ReactNode;
  readonly t: T;
}

export function EventGallery({ gallery, action, children, t }: GalleryProps): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const [viewing, setViewing] = useState<GalleryItem>();
  const photos = gallery.items.filter((item) => item.photo);
  const position = viewing ? photos.indexOf(viewing) : -1;
  const move = (by: number) => setViewing(photos[(position + by + photos.length) % photos.length]);
  return (
    <div className="ag-page">
      <header className="ag-bar">
        <a href="/archive">
          <ChevronLeft aria-hidden="true" size={20} />
          {t("Archive")}
        </a>
        {action}
      </header>
      <h1 dir="auto">{gallery.title}</h1>
      <div className="ag-meta">
        <span>
          {gallery.items.length ? t("{n, plural, one {# item} other {# items}}", { n: gallery.items.length }) : t("Nothing shared yet")}
        </span>
        <a href="?full=1">
          {t("Open in Archive")}
          <ExternalLink aria-hidden="true" size={15} />
        </a>
      </div>
      {children}
      <div className="ag-gallery">
        {gallery.items.map((item, i) => {
          const src = item.preview ?? item.photo;
          const label = item.title || (item.photo ? t("Photo") : t("No name"));
          const content = (
            <>
              <span className="ag-tile">
                {src ? (
                  <img src={src} alt="" loading={i < 5 ? "eager" : "lazy"} fetchPriority={i < 5 ? "high" : "auto"} decoding="async" />
                ) : (
                  <FileText aria-hidden="true" size={38} />
                )}
              </span>
              <span dir="auto">{label}</span>
            </>
          );
          return item.photo ? (
            <button
              type="button"
              key={item.href}
              onClick={() => {
                setViewing(item);
                dialog.current?.showModal();
              }}
            >
              {content}
            </button>
          ) : (
            <a href={item.href} key={item.href}>
              {content}
            </a>
          );
        })}
      </div>
      <dialog
        className="ag-view"
        ref={dialog}
        aria-label={viewing?.title || t("Photo")}
        onClose={() => setViewing(undefined)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          move(e.key === "ArrowLeft" ? -1 : 1);
        }}
      >
        <div className="ag-tools">
          <a href={viewing?.href} dir="auto">
            {viewing?.title || t("Photo")}
            <ExternalLink aria-hidden="true" size={16} />
          </a>
          {viewing?.photo && (
            <a href={viewing.photo} download>
              <Download aria-hidden="true" size={18} />
              {t("Download")}
            </a>
          )}
          <button type="button" aria-label={t("Close")} onClick={() => dialog.current?.close()}>
            <X aria-hidden="true" />
          </button>
        </div>
        {viewing && <img key={viewing.href} src={viewing.photo} alt={viewing.title || t("Photo")} />}
        {photos.length > 1 && (
          <div className="ag-step">
            <button
              type="button"
              aria-label={t("Previous Item", { $ctx: "Button: previous item in the channel" })}
              onClick={() => move(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </button>
            <span aria-live="polite">
              {position + 1} / {photos.length}
            </span>
            <button type="button" aria-label={t("Next Item", { $ctx: "Button: next item in the channel" })} onClick={() => move(1)}>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )}
      </dialog>
    </div>
  );
}
