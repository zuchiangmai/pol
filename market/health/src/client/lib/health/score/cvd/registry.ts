import type { ModelId } from "./assess.ts";

interface ModelInfo {
  name: string;
  version: string;
  source: string;
  outcome: "ascvd" | "cvd";
  ages: readonly [number, number];
}

export const MODELS: Record<ModelId, ModelInfo> = {
  chinaPar: {
    name: "China-PAR",
    version: "10-year equations (2016), coefficients reconstructed from the official calculator by PyCVDRisk",
    source: "Yang X, et al. Circulation. 2016;134(19):1430–1440",
    outcome: "ascvd",
    ages: [35, 74],
  },
  score2: {
    name: "SCORE2",
    version: "2021, ESC 2021 risk regions",
    source: "SCORE2 working group. Eur Heart J. 2021;42(25):2439–2454",
    outcome: "cvd",
    ages: [40, 69],
  },
  score2op: {
    name: "SCORE2-OP",
    version: "2021, ESC 2021 risk regions",
    source: "SCORE2-OP working group. Eur Heart J. 2021;42(25):2455–2467",
    outcome: "cvd",
    ages: [70, 89],
  },
  prevent: {
    name: "PREVENT",
    version: "Base 10-year ASCVD equation (2024)",
    source: "Khan SS, et al. Circulation. 2024;149(6):430–449",
    outcome: "ascvd",
    ages: [30, 79],
  },
};

export const RELEASE = { risk: import.meta.env.DEV, preview: import.meta.env.DEV, older: false } as const;
