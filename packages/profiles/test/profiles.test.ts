import { compose } from "@pol/boot";
import { expect, test } from "vitest";
import { isProfileName, profiles } from "../src/index.ts";

test("all profiles compose cleanly with zero warnings onto host or device trees", () => {
  expect(Object.keys(profiles)).toEqual(["host", "dev", "device", "page", "health", "cli", "mcp", "daemon"]);
  for (const [key, profile] of Object.entries(profiles)) {
    expect(isProfileName(key)).toBe(true);
    expect(["host", "device"]).toContain(profile.kind);
    expect(["node", "browser"]).toContain(profile.runtime);
    const composition = compose(profile.layers);
    expect(composition.warnings, key).toEqual([]);
  }
  expect(isProfileName("unknown")).toBe(false);
  expect(profiles.device.runtime).toBe("browser");
  expect(profiles.page.runtime).toBe("browser");
  expect(profiles.health.runtime).toBe("browser");
  expect(profiles.host.runtime).toBe("node");
  expect(profiles.dev.runtime).toBe("node");
  expect(profiles.cli.runtime).toBe("node");
  expect(profiles.mcp.runtime).toBe("node");
  expect(profiles.daemon.runtime).toBe("node");
});

test("cli, mcp, and daemon profiles overlay bundle-device with runner plugins, nodeStorage injections, disabled browser rows, and intact upgrade grants", () => {
  const cli = compose(profiles.cli.layers);
  const byId = new Map(cli.rows.map((row) => [row.id, row]));

  expect(byId.get("log")?.config).toEqual({ level: 0 });
  expect(byId.get("node-storage")?.name).toBe("@pol/device/node-storage");
  expect(byId.get("commands")?.name).toBe("@pol/command");
  expect(byId.get("cli-runner")?.name).toBe("@pol/command/cli-runner");
  expect(byId.get("cli-tools")?.name).toBe("@pol/command/cli-tools");
  expect(byId.get("confirm")?.config).toEqual({ policy: "prompt" });

  expect(byId.get("keys")?.inject).toEqual(["nodeStorage"]);
  for (const id of ["data", "store", "files"]) {
    expect(byId.get(id)?.inject).toEqual(["nodeStorage", "activePod"]);
  }
  expect(byId.get("app-identity")?.inject).toEqual(["nodeStorage", "keys"]);
  expect(byId.get("app-notes")?.inject).toEqual(["projections"]);

  for (const id of ["views", "health", "registration", "near", "roster"]) {
    expect(byId.get(id)?.disabled, id).toBe(true);
  }

  expect(byId.get("apps")?.config).toEqual({ key: "", target: "", lazy: true });
  const upgradeTypes = (byId.get("upgrade")?.intercept?.keys as { readonly types?: readonly string[] } | undefined)?.types ?? [];
  expect(upgradeTypes).toHaveLength(36);

  const mcp = compose(profiles.mcp.layers);
  expect(mcp.rows.find((row) => row.id === "confirm")?.config).toEqual({ policy: "deny" });
  expect(mcp.rows.find((row) => row.id === "mcp")?.name).toBe("@pol/command/mcp");

  const daemon = compose(profiles.daemon.layers);
  expect(daemon.rows.find((row) => row.id === "confirm")?.config).toEqual({ policy: "deny" });
  expect(daemon.rows.find((row) => row.id === "cli-runner")?.name).toBe("@pol/command/cli-runner");
  expect(daemon.rows.find((row) => row.id === "daemon")?.name).toBe("@pol/command/daemon");
});
