import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type Block, EDITION_WAIT_MS } from "../model.ts";
import { nearWatch } from "./lib/near.ts";
import { PhotoDownload } from "./parts.tsx";
import type { ArchiveFace, ArchiveProps, T } from "./store.ts";

export type PhotoAsset = Pick<Block, "pic" | "picType" | "title" | "w" | "h">;

interface ImageProps {
  readonly image: PhotoAsset;
  readonly caption: string;
  readonly alt: string;
  readonly photoId?: string | undefined;
  readonly isCover?: boolean;
  readonly defer?: boolean;
  readonly t: T;
  readonly useFile: ArchiveProps["useFile"];
  readonly onReconnect?: ArchiveFace["onReconnect"];
}

type Failure = "source" | "timeout" | "load" | "decode";

interface Status {
  readonly phase: "deferred" | "loading" | "waiting" | "ready" | "failed";
  readonly attempts: number;
  readonly retry: number;
  readonly started: number;
  readonly elapsed?: number;
  readonly error?: Failure;
}

const delays = [400, 1400];

function Attempt({
  image,
  alt,
  isCover,
  useFile,
  loading,
  t,
  finish,
}: Pick<ImageProps, "image" | "alt" | "isCover" | "useFile" | "t"> & {
  readonly loading: boolean;
  readonly finish: (error?: Failure) => void;
}) {
  const url = useFile(image.pic, image.picType || "image/jpeg");
  const current = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => finish(url ? "timeout" : "source"), EDITION_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loading, finish, url]);

  const loaded = async (img: HTMLImageElement) => {
    try {
      await img.decode?.();
      if (current.current === img) finish(img.naturalWidth && img.naturalHeight ? undefined : "decode");
    } catch {
      if (current.current === img) finish("decode");
    }
  };
  return url ? (
    <>
      <img
        key={url}
        ref={current}
        src={url}
        alt={alt}
        width={image.w || undefined}
        height={image.h || undefined}
        fetchPriority={isCover ? "high" : "auto"}
        decoding="async"
        onError={() => finish("load")}
        onLoad={(e) => void loaded(e.currentTarget)}
      />
      {!loading && <PhotoDownload key={`save-${url}`} url={url} image={image} label={t("Download")} />}
    </>
  ) : null;
}

export function ArticleImage(props: ImageProps): ReactNode {
  const { image, caption, alt, photoId, isCover, defer, onReconnect, t } = props;
  const frame = useRef<HTMLDivElement>(null);
  const [state, set] = useState<Status>(() => ({
    phase: defer ? "deferred" : "loading",
    attempts: defer ? 0 : 1,
    retry: 0,
    started: performance.now(),
  }));
  const { phase, attempts, retry, error, elapsed } = state;

  const start = useCallback((automatic = false) => {
    const started = performance.now();
    set((prev) =>
      prev.phase === "ready" || prev.phase === "loading"
        ? prev
        : {
            phase: "loading",
            attempts: prev.attempts + 1,
            retry: automatic ? prev.retry + 1 : 0,
            started,
            ...(prev.error ? { error: prev.error } : {}),
          },
    );
  }, []);

  useEffect(() => {
    if (phase === "deferred" && frame.current) {
      const watch = nearWatch("900px 0px");
      watch.track(frame.current, start);
      return () => watch.stop();
    }
    if (phase !== "waiting" && phase !== "failed") return;
    const off = onReconnect?.(() => start());
    const timer = phase === "waiting" ? setTimeout(() => start(true), delays[retry]) : undefined;
    return () => {
      off?.();
      clearTimeout(timer);
    };
  }, [phase, retry, onReconnect, start]);

  const finish = useCallback(
    (failure?: Failure) => {
      const end = performance.now();
      const online = navigator.onLine !== false;
      set((prev) => {
        if (prev.phase !== "loading" || prev.attempts !== attempts) return prev;
        return {
          ...prev,
          phase: !failure ? "ready" : prev.retry < delays.length && online ? "waiting" : "failed",
          elapsed: Math.round(end - prev.started),
          ...(failure ? { error: failure } : {}),
        };
      });
    },
    [attempts],
  );

  const busy = phase === "loading" || phase === "waiting";
  const ratio = image.w && image.h ? `${image.w} / ${image.h}` : phase === "ready" ? "auto" : "3 / 2";
  return (
    <figure
      data-photo-id={photoId}
      data-cover={isCover ? "true" : undefined}
      data-state={phase}
      data-attempts={attempts}
      data-last-error={error}
      data-elapsed-ms={elapsed}
    >
      <div ref={frame} className="ar-ms-image" style={{ aspectRatio: ratio }} aria-busy={busy}>
        {phase === "ready" || phase === "loading" ? (
          <Attempt key={attempts} {...props} loading={phase === "loading"} finish={finish} />
        ) : null}
        {busy ? <span aria-hidden="true">{t("Loading…")}</span> : null}
        {phase === "failed" ? (
          <div role="status">
            {t("Image unavailable")}
            {!caption && alt ? <small>{alt}</small> : null}
            <button type="button" className="ar-dk-pill" onClick={() => start()}>
              {t("Try Again")}
            </button>
          </div>
        ) : null}
      </div>
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}
