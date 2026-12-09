import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  type DaemonCliIo,
  DEFAULT_DAEMON_IO,
  type ForegroundDaemonOptions,
  runDaemonClientCli,
  stripDaemonFlag,
  tryExecViaDaemon,
  tryResumeViaDaemon,
} from "@pol/command/daemon-client";

export { stripDaemonFlag, tryExecViaDaemon, tryResumeViaDaemon };

function resolveDaemonEntrypoint(): string {
  const arg1 = process.argv[1];
  if (arg1 && existsSync(arg1)) {
    const file = basename(arg1);
    if (file === "pol.mjs" || file === "main.ts") {
      return resolve(arg1);
    }
  }
  const candidates = [
    resolve(import.meta.dirname, "main.ts"),
    resolve(import.meta.dirname, "pol.mjs"),
    resolve(import.meta.dirname, "..", "pol.mjs"),
    resolve(import.meta.dirname, "..", "dist", "pol.mjs"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return resolve(import.meta.dirname, "main.ts");
}

async function runForegroundDaemon(options: ForegroundDaemonOptions): Promise<number> {
  const [{ boot }, { buildDeviceRuntimeBoot }] = await Promise.all([import("@pol/boot"), import("./runtime.ts")]);
  const bootSpec = await buildDeviceRuntimeBoot({
    profile: "daemon",
    dir: options.dataDir,
    ...(options.city !== undefined ? { city: options.city } : {}),
    local: options.local,
    confirmPolicy: "deny",
  });
  const daemonOverlay = {
    source: "pol-daemon-cli",
    patches: [
      {
        op: "config" as const,
        id: "daemon",
        config: {
          idleMs: options.idleMs,
          cityInput: options.city ?? "",
        },
      },
    ],
  };

  const app = await boot(bootSpec.profile, [bootSpec.overlay, daemonOverlay], { modules: bootSpec.modules });
  const onSignal = (): void => {
    void app.ctx.daemon.shutdown();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    await app.ctx.daemon.done;
    return 0;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await app.dispose();
  }
}

export async function runDaemonCli(argv: readonly string[], io: DaemonCliIo = DEFAULT_DAEMON_IO): Promise<number> {
  return runDaemonClientCli(argv, {
    io,
    resolveEntrypoint: resolveDaemonEntrypoint,
    runForeground: runForegroundDaemon,
  });
}
