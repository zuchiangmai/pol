import { opSpec } from "./ops.ts";

export interface CheckGate {
  before(op: string): string[];
  run(): string[];
}

export function checkGate(check: () => string[], due: boolean): CheckGate {
  let pending = due;
  const run = () => {
    if (!pending) return [];
    pending = false;
    return check();
  };
  return { run, before: (op) => (opSpec(op)?.kind === "read" ? [] : run()) };
}
