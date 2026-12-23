import { join } from "node:path";
import { build, type Rolldown } from "vite";

export const WEB = join(import.meta.dirname, "..");

export interface WebBuild {
  readonly chunks: readonly Rolldown.OutputChunk[];
  readonly warnings: readonly { readonly code?: string | undefined; readonly message: string }[];
}

export async function buildWeb(outDir: string): Promise<WebBuild> {
  const warnings: { readonly code?: string | undefined; readonly message: string }[] = [];
  let chunks: Rolldown.OutputChunk[] = [];
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({
      configFile: join(WEB, "vite.config.ts"),
      logLevel: "silent",
      build: {
        outDir,
        emptyOutDir: true,
        rolldownOptions: {
          onwarn(warning) {
            warnings.push({ code: warning.code, message: warning.message });
          },
        },
      },
      plugins: [
        {
          name: "test-chunks",
          writeBundle(_options, bundle) {
            chunks = Object.values(bundle).filter((file): file is Rolldown.OutputChunk => file.type === "chunk");
          },
        },
      ],
    });
  } finally {
    process.env.NODE_ENV = mode;
  }
  return { chunks, warnings };
}
