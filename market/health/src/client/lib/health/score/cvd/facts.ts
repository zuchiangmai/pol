export const MG_PER_MMOL = 38.6654;
export const TG_MG_PER_MMOL = 88.57;

export type Answer = "yes" | "no" | "unsure";
type Smoking = "current" | "former" | "never" | "unsure";

export interface Measure {
  value: number;
  unit: string;
  at: number;
  tz_min?: number;
  source: string;
  connector: string;
  flag?: "H" | "L";
  cmp?: string;
}

export interface BpWindow extends Measure {
  dbp: number | null;
  n: number;
  days: number;
  from: number;
}

export interface Answers {
  smoking: Smoking | null;
  diabetes: Answer | null;
  bpMed: Answer | null;
  lipidMed: Answer | null;
  known: Answer | null;
  fh: Answer | null;
  ckd: Answer | null;
  family: Answer | null;
  pregnant: Answer | null;
}

export const ANSWER_CODES: Record<keyof Answers, string> = {
  smoking: "x:cvd_smoking",
  diabetes: "x:cvd_diabetes",
  bpMed: "x:cvd_bp_med",
  lipidMed: "x:cvd_lipid_med",
  known: "x:cvd_known",
  fh: "x:cvd_fh",
  ckd: "x:cvd_ckd",
  family: "x:cvd_family",
  pregnant: "x:cvd_pregnant",
};

export type LabKey = "tc" | "hdl" | "ldl" | "tg" | "apob" | "lpaMass" | "lpaMol" | "hba1c" | "egfr" | "creatinine" | "uacr";

export interface Facts {
  sex: "male" | "female" | null;
  age: number | null;
  region: string | null;
  north: "north" | "south" | "unsure" | null;
  urban: "urban" | "rural" | "unsure" | null;
  chinese: Answer | null;
  answers: Answers;
  bp: BpWindow | null;
  waist: Measure | null;
  labs: Partial<Record<LabKey, Measure>>;
  lipids: { tc: Measure; hdl: Measure } | null;
  restingHr: Measure | null;
  hrv: Measure | null;
  vo2max: Measure | null;
}
