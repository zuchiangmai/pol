// The types of the QR code and the camera's viewfinder (src/qr/index.js, V0.2's
// plain JavaScript), as the pages that show or scan a code import them:
// `@pol/ui/qr`.

declare module "@pol/ui/qr" {
  /** An SVG QR code of `text`. */
  export function qr(text: string): Promise<string>;
  /** The text of the QR code in a picture, read on this device; undefined when it holds none. */
  export function readImage(file: Blob): Promise<string | undefined>;
  /** The viewfinder in `box`: the camera opens on the person's press; returns the function that closes it. */
  export function lens(box: HTMLElement, onHit: (code: string) => void, options?: { auto?: boolean }): () => void;
}
