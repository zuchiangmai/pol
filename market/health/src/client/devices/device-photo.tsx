import type { CSSProperties } from "react";
import dynamoPlus from "./dynamo-plus.webp";
import forcedecks from "./forcedecks.webp";
import kickrBike from "./kickr-bike.webp";
import type { Kind } from "./registry.ts";
import secaMbca from "./seca-mbca.webp";

const PHOTOS = {
  fd: { src: forcedecks, alt: "VALD ForceDecks", width: 720, height: 403 },
  seca: { src: secaMbca, alt: "SECA mBCA Pro", width: 344, height: 640 },
  bike: { src: kickrBike, alt: "Wahoo KICKR BIKE SHIFT", width: 720, height: 481 },
  dynamo: { src: dynamoPlus, alt: "VALD DynaMo Plus", width: 720, height: 287 },
} as const satisfies Record<Kind, { src: string; alt: string; width: number; height: number }>;

export function DevicePhoto({ kind, mark }: { kind: Kind; mark?: "power" | undefined }) {
  const p = PHOTOS[kind];
  const img = (
    <img
      src={p.src}
      alt={p.alt}
      width={p.width}
      height={p.height}
      decoding="async"
      style={{ "--ar": p.width / p.height } as CSSProperties}
    />
  );
  return (
    <figure className="h-dev-photo" data-kind={kind}>
      {mark ? (
        <span className="h-dev-shot">
          {img}
          <span className="h-dev-mark" data-mark={`${kind}-${mark}`} aria-hidden="true" />
        </span>
      ) : (
        img
      )}
    </figure>
  );
}
