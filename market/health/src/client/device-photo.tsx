import dynamoPlus from "./devices/dynamo-plus.webp";
import forcedecks from "./devices/forcedecks.webp";
import kickrBike from "./devices/kickr-bike.webp";
import secaMbca from "./devices/seca-mbca.webp";

const PHOTOS = {
  forcedecks: { src: forcedecks, alt: "VALD ForceDecks", width: 720, height: 403 },
  seca: { src: secaMbca, alt: "SECA mBCA Pro", width: 344, height: 640 },
  bike: { src: kickrBike, alt: "Wahoo KICKR BIKE SHIFT", width: 720, height: 481 },
  dynamo: { src: dynamoPlus, alt: "VALD DynaMo Plus", width: 720, height: 287 },
} as const;

export function DevicePhoto({ kind, mark }: { kind: keyof typeof PHOTOS; mark?: "power" | undefined }) {
  const p = PHOTOS[kind];
  const img = <img src={p.src} alt={p.alt} width={p.width} height={p.height} decoding="async" />;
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
