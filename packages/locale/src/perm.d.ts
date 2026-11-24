// The types of V0.2's plain words for what an app may do with records
// (src/perm.js), as the workshop imports it: `@pol/locale/perm` is that
// one module, so its sentences are V0.2's, in V0.2's domain, and translated.

declare module "@pol/locale/perm" {
  /** One record type said as a sentence: what reading or writing it means for the person, and whether that is sensitive. */
  export function describe(
    type: string,
    mode: "read" | "write",
  ): { readonly text: string; readonly code: string; readonly hot: boolean; readonly own: boolean };
  /** The class a record type is in, said as one word (活动, 布告栏); a class with no word is said as itself, its prefix. */
  export function kindOf(type: string): string;
}
