export interface JsQrOptions {
  readonly inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth";
}

declare function jsQR(data: Uint8ClampedArray, width: number, height: number, options?: JsQrOptions): { readonly data: string } | null;

export default jsQR;
