import { describe, expect, it } from "vitest";
import { type CheckAsk, checkRequest, type MapAsk, mapRequest, readChecks, readPicks } from "../src/client/lib/ai/map.ts";

const ask = (name: string, codes: string[]): MapAsk => ({
  name,
  unit: "mg/dL",
  text: false,
  choices: codes.map((code) => ({ code, name: `${code} name`, zh: "", unit: "mg/dL" })),
});
const asks = [ask("肌酐", ["loinc:2160-0", "loinc:2161-8"]), ask("葡萄糖", ["loinc:2345-7"]), ask("x", ["loinc:1742-6"])];

describe("naming report rows by the verified model", () => {
  it("shows each row with its facts and candidates, and the report's rows for context", () => {
    const req = mapRequest(asks, ["肌酐 [尿液] (urine)", "葡萄糖"]);
    const user = req.messages[1]?.content;
    expect(typeof user === "string" && user).toContain('Row 1: name "肌酐", unit "mg/dL", value number');
    expect(typeof user === "string" && user).toContain("  2161-8 | loinc:2161-8 name\n");
    expect(typeof user === "string" && user).toContain("- 肌酐 [尿液] (urine)");
    expect(req.response_format).toMatchObject({ type: "json_schema" });
    const system = req.messages[0]?.content;
    expect(typeof system === "string" && system).toContain("states a condition of the test, such as fasting");
  });

  it("takes only codes listed for that row, written bare as the model sees them or with the prefix, and null otherwise", () => {
    const picks = readPicks(
      JSON.stringify({
        picks: [
          { row: 1, code: "loinc:2161-8" },
          { row: 2, code: "loinc:9999-9" },
          { row: 3, code: null },
          { row: 7, code: "loinc:1742-6" },
          { row: "1", code: "loinc:2160-0" },
        ],
      }),
      asks,
    );
    expect(picks).toEqual(["loinc:2161-8", null, null]);
    expect(readPicks('```json\n{"picks":[{"row":2,"code":"loinc:2345-7"}]}\n```', asks)).toEqual([null, "loinc:2345-7", null]);
    expect(readPicks('{"picks":[{"row":1,"code":"2161-8"},{"row":2,"code":" 2345-7 "}]}', asks)).toEqual([
      "loinc:2161-8",
      "loinc:2345-7",
      null,
    ]);
    expect(() => readPicks("not json", asks)).toThrow();
  });
});

describe("checking a proposed code against its row", () => {
  const term = {
    code: "loinc:3053-6",
    name: "Triiodothyronine (T3) [Mass/volume] in Serum or Plasma",
    component: "Triiodothyronine",
    property: "MCnc",
    time: "Pt",
    system: "Ser/Plas",
    scale: "Qn",
  };
  const checks: CheckAsk[] = [
    { name: "游离T3(FT3)", analyte: "Triiodothyronine free", unit: "pmol/L", text: false, term },
    { name: "总T3", unit: "nmol/L", text: false, term },
  ];

  it("shows each row with the proposed term's LOINC parts", () => {
    const user = checkRequest(checks).messages[1]?.content;
    expect(typeof user === "string" && user).toContain(
      'Row 1: name "游离T3(FT3)", analyte "Triiodothyronine free", unit "pmol/L", value number',
    );
    expect(typeof user === "string" && user).toContain(
      'proposed 3053-6: "Triiodothyronine (T3) [Mass/volume] in Serum or Plasma"; component "Triiodothyronine"; property MCnc; time Pt',
    );
  });

  it("counts only an explicit yes, and a row left out or out of range as no", () => {
    expect(readChecks('{"checks":[{"row":2,"same":true},{"row":1,"same":false},{"row":9,"same":true}]}', checks)).toEqual([false, true]);
    expect(readChecks('{"checks":[{"row":1,"same":"yes"}]}', checks)).toEqual([false, false]);
    expect(() => readChecks("nope", checks)).toThrow();
  });
});
