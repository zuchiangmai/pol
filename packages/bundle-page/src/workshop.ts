import type { ModuleTable } from "@pol/boot";

export function workshopModules(files: ModuleTable = import.meta.glob("./workshop/*/*/index.ts")): ModuleTable {
  const modules: Record<string, () => Promise<unknown>> = {};
  for (const [path, load] of Object.entries(files)) {
    const match = /^\.\/workshop\/([a-z2-7]{26})\/(b[a-z2-7]+)\/index\.ts$/.exec(path);
    if (!match) throw new Error(`Expected workshop/<app ID>/<listing CID>/index.ts, received ${path}`);
    modules[`@pol-market/${match[1]}/${match[2]}`] = load;
  }
  return modules;
}
