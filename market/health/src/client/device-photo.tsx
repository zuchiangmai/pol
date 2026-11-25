/* pol: 自助检测页上设备的样子（负责人 2026-11-25）：顾客拿图和眼前的设备对一下，扫错了二维码一眼就看得出来；图下不另加说明（负责人）。
   图是负责人给的，压成 WebP 放在 devices/ 里，随页面走。 */

import forcedecks from "./devices/forcedecks.webp";
import secaMbca from "./devices/seca-mbca.webp";

const PHOTOS = {
  forcedecks: { src: forcedecks, alt: "VALD ForceDecks", width: 720, height: 403 },
  seca: { src: secaMbca, alt: "seca mBCA Pro", width: 344, height: 640 },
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
