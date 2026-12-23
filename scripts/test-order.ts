import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

export class PlanSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    const plan = process.env.POL_TEST_PLAN;
    if (!plan) return sorted;
    const { assigned } = JSON.parse(readFileSync(plan, "utf8")) as { readonly assigned: readonly string[] };
    const ranks = new Map(assigned.map((path, rank) => [join(this.ctx.config.root, path), rank]));
    const rankOf = (file: TestSpecification) => ranks.get(file.moduleId) ?? assigned.length;
    return sorted.sort((a, b) => rankOf(a) - rankOf(b));
  }
}
