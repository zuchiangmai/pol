declare function renderSvg(
  text: string,
  options?: {
    type?: "svg";
    errorCorrectionLevel?: "L" | "M" | "Q" | "H";
    margin?: number;
    color?: { dark?: string; light?: string };
  },
): Promise<string>;

export { renderSvg as toString };
