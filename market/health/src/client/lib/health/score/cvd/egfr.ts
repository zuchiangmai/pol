export function ckdEpi2021(creatinineMgdl: number, age: number, sex: "male" | "female"): number {
  const k = sex === "female" ? 0.7 : 0.9;
  const a = sex === "female" ? -0.241 : -0.302;
  const r = creatinineMgdl / k;
  return 142 * Math.min(r, 1) ** a * Math.max(r, 1) ** -1.2 * 0.9938 ** age * (sex === "female" ? 1.012 : 1);
}
