import { join } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

export class PlanSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files);
    const order = process.env.POL_TEST_ORDER;
    if (!order) return sorted;
    const paths = JSON.parse(order) as readonly string[];
    const ranks = new Map(paths.map((path, rank) => [join(this.ctx.config.root, path), rank]));
    const rankOf = (file: TestSpecification) => ranks.get(file.moduleId) ?? paths.length;
    return sorted.sort((a, b) => rankOf(a) - rankOf(b));
  }
}
