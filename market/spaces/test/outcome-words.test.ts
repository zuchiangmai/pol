import { reviewDecisionOf } from "@pol/app-kit";
import { applyLanguages, appWords } from "@pol/locale/words";
import { expect, test } from "vitest";

const refusals = (app: string): string[] => {
  const t = appWords(app);
  const said = (raw: Record<string, unknown>): string => {
    const out = reviewDecisionOf(raw, 10);
    return out.ok ? "" : t(out.error.messageKey);
  };
  return [
    said({}),
    said({ decision: "approve", reason: "x" }),
    said({ decision: "decline" }),
    said({ decision: "decline", reason: "x".repeat(11) }),
  ];
};

test("a review the kit refuses is said in the person's language in every app that reviews", async () => {
  await applyLanguages(["zh-Hans"]);
  for (const app of ["spaces", "curate"]) {
    expect(refusals(app)).toEqual(["请选择通过或驳回", "通过时不填写理由", "请填写驳回理由", "理由太长了"]);
  }
  await applyLanguages(["en"]);
  for (const app of ["spaces", "curate"]) {
    expect(refusals(app)).toEqual([
      "Choose approve or decline.",
      "Approving takes no reason.",
      "Give a reason for declining.",
      "The reason is too long.",
    ]);
  }
});
