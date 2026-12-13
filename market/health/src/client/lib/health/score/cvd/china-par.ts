interface ChinaParInput {
  sex: "male" | "female";
  age: number;
  sbp: number;
  bpTreated: boolean;
  tcMgdl: number;
  hdlMgdl: number;
  waistCm: number;
  smoker: boolean;
  diabetes: boolean;
  north: boolean;
  urban: boolean;
  family: boolean;
}

const MEN = {
  intercept: -144.1937883486478,
  lnAge: 31.965,
  lnSbpTreated: 27.386684043419617,
  lnSbpUntreated: 26.146297821672423,
  lnTc: 0.6215417021632855,
  lnHdl: -0.695,
  lnWaist: -0.7118835998895853,
  smoker: 3.95645493831421,
  diabetes: 0.3566579228609107,
  north: 0.4750878028848161,
  urban: -0.16407484976074288,
  family: 6.223529477031479,
  lnAgeSbpTreated: -6.017495500454491,
  lnAgeSbpUntreated: -5.73042234863922,
  lnAgeSmoker: -0.9394706800412816,
  lnAgeFamily: -1.5346038652071865,
};

const WOMEN = {
  intercept: -121.43380009999221,
  lnAge: 24.867989733703453,
  lnSbpTreated: 20.705000000000002,
  lnSbpUntreated: 19.97718489528407,
  lnTc: 0.057856613229397606,
  lnHdl: -0.2173310647554857,
  lnWaist: 1.4759686091943203,
  smoker: 0.495,
  diabetes: 0.5667325480702,
  north: 0.5438709430770616,
  urban: 0,
  family: 0,
  lnAgeSbpTreated: -4.5270497215711405,
  lnAgeSbpUntreated: -4.358851465150858,
  lnAgeSmoker: 0,
  lnAgeFamily: 0,
};

export const CHINA_PAR_RANGE = {
  age: [35, 74],
  sbp: [70, 200],
  tcMgdl: [80, 400],
  hdlMgdl: [20, 130],
  waistCm: [50, 130],
} as const;

export function chinaPar(p: ChinaParInput): number {
  const c = p.sex === "male" ? MEN : WOMEN;
  const la = Math.log(p.age);
  const ls = Math.log(p.sbp);
  const b = (v: boolean) => (v ? 1 : 0);
  const lp =
    c.intercept +
    c.lnAge * la +
    (p.bpTreated ? c.lnSbpTreated * ls + c.lnAgeSbpTreated * la * ls : c.lnSbpUntreated * ls + c.lnAgeSbpUntreated * la * ls) +
    c.lnTc * Math.log(p.tcMgdl) +
    c.lnHdl * Math.log(p.hdlMgdl) +
    c.lnWaist * Math.log(p.waistCm) +
    c.smoker * b(p.smoker) +
    c.diabetes * b(p.diabetes) +
    c.north * b(p.north) +
    c.urban * b(p.urban) +
    c.family * b(p.family) +
    c.lnAgeSmoker * la * b(p.smoker) +
    c.lnAgeFamily * la * b(p.family);
  return 1 - Math.exp(-Math.exp(lp));
}

export function chinaParBand(pct: number): "low" | "moderate" | "high" {
  const shown = Math.round(pct * 10) / 10;
  return shown >= 10 ? "high" : shown >= 5 ? "moderate" : "low";
}
