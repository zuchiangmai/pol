import type { CSSProperties } from "react";
import { DEVICES, type Kind } from "./registry.tsx";

export function DevicePhoto({ kind, mark }: { kind: Kind; mark?: "power" | undefined }) {
  const p = DEVICES[kind].photo;
  const img = (
    <img
      src={p.src}
      alt={DEVICES[kind].model}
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
