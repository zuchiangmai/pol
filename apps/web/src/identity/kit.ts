// V0.2's QR code and camera kit (packages/ui/src/v02/lib/ui.js `qr`, `lens`),
// loaded when a page that links devices is opened, not at start.

import type { Kit } from "./link-pages.ts";

export const loadKit = async (): Promise<Kit> => {
  const ui = await import("@pol/ui/v02/ui");
  return { qr: ui.qr, lens: (box, onHit) => ui.lens(box, onHit) };
};
