declare function renderSvg(
  text: string,
  options?: {
    type?: "svg";
    errorCorrectionLevel?: "L" | "M" | "Q" | "H";
    margin?: number;
    color?: { dark?: string; light?: string };
  },
): Promise<string>;

declare function createQr(
  text: string,
  options?: {
    errorCorrectionLevel?: "L" | "M" | "Q" | "H";
  },
): {
  readonly modules: {
    readonly size: number;
    readonly data: Uint8Array;
  };
};

export { createQr as create, renderSvg as toString };
