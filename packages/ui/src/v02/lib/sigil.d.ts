// What strict code needs of sigil.js.
/** An identity's mark as SVG markup: the same picture as the kernel's <sigil> for the same identity number. */
export function sigil(id: string, size?: number): string;
/** A city's logo when its coordinators gave one, otherwise the city's mark. */
export function cityMark(c: { readonly id: string; readonly logo?: unknown }, size?: number): string;
