// What 大使馆's interface plugin uses of V0.2's kit, packages/ui/src/v02/lib/ui.js (plain JS, exported by @pol/ui as
// ./v02/ui): its viewfinder, until the parts library has one.
declare module "@pol/ui/v02/ui" {
  /** V0.2's viewfinder in `box`: the camera opens on the person's press; returns the function that closes it. */
  export function lens(box: HTMLElement, onHit: (code: string) => void, options?: { auto?: boolean }): () => void;
}
