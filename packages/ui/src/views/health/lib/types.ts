// V0.2's signed record (sibian-os src/lib/types.d.ts, Rec), as far as health's
// code reads it: an envelope `e` and its proofs. Health in pol signs none.
export interface Rec {
  e: { type: string; by: string | null; key: string; deps: string[]; links: string[]; body: any; at: number; [k: string]: unknown };
  [k: string]: unknown;
}
