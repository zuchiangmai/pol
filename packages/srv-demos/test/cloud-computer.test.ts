import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, it, vi } from "vitest";
import { makeDataDir, openServer, say } from "./support.ts";

const { made, computer } = vi.hoisted(() => {
  const made: string[] = [];
  const computer = {
    ssh: async () => ({ exitCode: 0 }),
    upload: async () => undefined,
    download: async () => undefined,
  };
  return { made, computer };
});

vi.mock("@exedev/sdk", async (original) => ({
  ...(await original<typeof import("@exedev/sdk")>()),
  exedev: () => ({
    new: async (options: object) => {
      made.push(`new ${JSON.stringify(options)}`);
      return computer;
    },
    vm: (name: string) => ({
      cp: async (options: object) => {
        made.push(`copy of ${name} ${JSON.stringify(options)}`);
        return computer;
      },
    }),
  }),
}));

it("copies a Bot's cloud computer from the site's base when there is one", async () => {
  const run = async (options: object) => {
    const server = await openServer(() => say("ok"), { dataDir: makeDataDir(), exeToken: "test", exePool: "pool", ...options });
    const env = server.engine.vmPool.resolveEnv({ ownerId: "alice", botId: "demos" });
    expect(await env.exec("true", {}, BACKGROUND_CONTEXT)).toMatchObject({ ok: true });
  };
  await run({ exeBaseVm: "base-preview" });
  await run({});
  expect(made).toEqual(['copy of base-preview {"pool":"pool","egress":"all"}', 'new {"pool":"pool","egress":"all","no-email":true}']);
});
