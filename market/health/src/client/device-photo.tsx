import forcedecks from "./devices/forcedecks.webp";
import kickrBike from "./devices/kickr-bike.webp";
import secaMbca from "./devices/seca-mbca.webp";

const PHOTOS = {
  forcedecks: { src: forcedecks, alt: "VALD ForceDecks", width: 720, height: 403 },
  seca: { src: secaMbca, alt: "seca mBCA Pro", width: 344, height: 640 },
  bike: { src: kickrBike, alt: "Wahoo KICKR BIKE SHIFT", width: 720, height: 481 },
} as const;

/** The device's photo, to set beside the device in front of the person */
export function DevicePhoto({ kind }: { kind: keyof typeof PHOTOS }) {
  const p = PHOTOS[kind];
  return (
    <figure className="h-dev-photo" data-kind={kind}>
      <img src={p.src} alt={p.alt} width={p.width} height={p.height} decoding="async" />
    </figure>
  );
}
