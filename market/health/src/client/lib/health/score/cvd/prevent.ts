interface PreventInput {
  sex: "male" | "female";
  age: number;
  tcMgdl: number;
  hdlMgdl: number;
  sbp: number;
  egfr: number;
  diabetes: boolean;
  smoker: boolean;
  bpTreated: boolean;
  statin: boolean;
}

const ASCVD = {
  female: [
    0.719883, 0.1176967, -0.151185, -0.0835358, 0.3592852, 0.8348585, 0.4831078, 0.4864619, 0.0397779, 0.2265309, -0.0592374, -0.0395762,
    0.0844423, -0.0567839, 0.0325692, -0.1035985, -0.2417542, -0.0791142, -0.1671492, -3.819975,
  ],
  male: [
    0.7099847, 0.1658663, -0.1144285, -0.2837212, 0.3239977, 0.7189597, 0.3956973, 0.3690075, 0.0203619, 0.2036522, -0.0865581, -0.0322916,
    0.114563, -0.0300005, 0.0232747, -0.0927024, -0.2018525, -0.0970527, -0.1217081, -3.500655,
  ],
} as const;

export const PREVENT_RANGE = { age: [30, 79], sbp: [90, 200], tcMgdl: [130, 320], hdlMgdl: [20, 100], egfr: [15, 140] } as const;

const MGDL_TO_MMOL = 0.02586;

export function preventAscvd(p: PreventInput): number {
  const age = (p.age - 55) / 10;
  const nonHdl = (p.tcMgdl - p.hdlMgdl) * MGDL_TO_MMOL - 3.5;
  const hdl = (p.hdlMgdl * MGDL_TO_MMOL - 1.3) / 0.3;
  const sbpLt = (Math.min(p.sbp, 110) - 110) / 20;
  const sbpGe = (Math.max(p.sbp, 110) - 130) / 20;
  const eLt = (Math.min(p.egfr, 60) - 60) / -15;
  const eGe = (Math.max(p.egfr, 60) - 90) / -15;
  const dm = p.diabetes ? 1 : 0;
  const smk = p.smoker ? 1 : 0;
  const bp = p.bpTreated ? 1 : 0;
  const st = p.statin ? 1 : 0;
  const x = [
    age,
    nonHdl,
    hdl,
    sbpLt,
    sbpGe,
    dm,
    smk,
    eLt,
    eGe,
    bp,
    st,
    bp * sbpGe,
    st * nonHdl,
    age * nonHdl,
    age * hdl,
    age * sbpGe,
    age * dm,
    age * smk,
    age * eLt,
    1,
  ];
  const b = ASCVD[p.sex];
  const lp = x.reduce((s, v, i) => s + v * (b[i] as number), 0);
  return 1 / (1 + Math.exp(-lp));
}
