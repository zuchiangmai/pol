// What the shell uses of V0.2's kit, packages/ui/src/v02/lib/ui.js (plain JS, exported by @pol/ui as ./v02/ui).
declare module "@pol/ui/v02/ui" {
  /** An SVG QR code of `text`. */
  export function qr(text: string): Promise<string>;
  /** V0.2's viewfinder in `box`: the camera opens on the person's press; returns the function that closes it. */
  export function lens(box: HTMLElement, onHit: (code: string) => void, options?: { auto?: boolean }): () => void;
}
