import { writeFileSync } from "node:fs";
import type { Reporter, TestCase } from "vitest/node";

export default class CordisReporter implements Reporter {
  private readonly timeouts: string[] = [];

  onTestCaseResult(test: TestCase) {
    if (test.result().errors?.some((error) => /timed out in \d+ms/.test(error.message ?? ""))) this.timeouts.push(test.name);
  }

  onTestRunEnd(...[, errors, reason]: Parameters<NonNullable<Reporter["onTestRunEnd"]>>) {
    writeFileSync("run-status.json", JSON.stringify({ reason, errors, timeouts: this.timeouts.sort() }));
  }
}
