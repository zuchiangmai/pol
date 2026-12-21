import type { Rolldown, TsdownPlugin, UserConfig } from "tsdown";

export function clientConfig(
  manifest: { name: string; exports: Record<string, string>; dsh?: { client: { external: string[] } } },
  packageDir: string,
  entry: string,
  fromSource: true,
): Omit<UserConfig, "deps" | "plugins" | "inputOptions" | "outputOptions"> & {
  inputOptions: Rolldown.InputOptions;
  deps: { neverBundle: (id: string) => boolean };
  outputOptions: Rolldown.OutputOptions;
  plugins: TsdownPlugin[];
};
