// What pol's pages use of V0.2's kit, packages/ui/src/v02/lib/ui.js (plain JS, exported by @pol/ui as ./v02/ui): the
// camera's viewfinder, for 连接新设备 here, 活动's check-in (market/events) and 健康服务台; and V0.2's QR code, which
// 健康服务台 still draws with. They go with V0.2's kit (P6), once the parts library has a viewfinder of its own.
declare module "@pol/ui/v02/ui" {
  /** An SVG QR code of `text`. */
  export function qr(text: string): Promise<string>;
  /** V0.2's viewfinder in `box`: the camera opens on the person's press; returns the function that closes it. */
  export function lens(box: HTMLElement, onHit: (code: string) => void, options?: { auto?: boolean }): () => void;
}
