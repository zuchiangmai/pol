import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Config } from "../src/config.ts";

const deploy = join(import.meta.dirname, "../../../deploy");

describe("the settings of the assistant", () => {
  it.each(globSync("*/layer.json", { cwd: deploy }))("takes what %s gives", (path) => {
    const layer = JSON.parse(readFileSync(join(deploy, path), "utf8")) as { patches: { op: string; id: string; config?: unknown }[] };
    for (const { op, id, config } of layer.patches) if (op === "config" && id === "demos") expect(() => Config(config)).not.toThrow();
  });

  it("copies cloud computers from the one that a site names, and refuses a setting it does not have", () => {
    expect(Config({ exeBaseVm: "pol-agent-base-preview" }).exeBaseVm).toBe("pol-agent-base-preview");
    expect(() => Config({ exeImage: "exeuntu" })).toThrow();
  });
});
