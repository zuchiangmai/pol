const browserDirectories = [
  "Cache",
  "Code Cache",
  "CacheStorage",
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GraphiteDawnCache",
  "Crashpad",
  "startup_cache",
  "cache2",
  "ActorSafetyLists",
  "CertificateRevocation",
  "component_crx_cache",
  "Crowd Deny",
  "DeferredBrowserMetrics",
  "Dictionaries",
  "extensions_crx_cache",
  "hyphen-data",
  "OnDeviceHeadSuggestModel",
  "optimization_guide_model_store",
  "OptimizationHints",
  "PKIMetadata",
  "Safe Browsing",
  "SafetyTips",
  "screen_ai",
  "Subresource Filter",
  "WasmTtsEngine",
  "WidevineCdm",
  "ZxcvbnData",
];
const browserFiles = [
  "BrowserMetrics",
  "BrowserMetrics-spare.pma",
  "DevToolsActivePort",
  "SingletonCookie",
  "SingletonLock",
  "SingletonSocket",
  ".parentlock",
  "lock",
];
const alternatives = (names: readonly string[]) =>
  names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const exclusions = [
  {
    pattern:
      "(.*/)?(\\.cache|\\.npm|\\.pnpm-store|\\.local/share/pnpm/store|node_modules|\\.venv|__pycache__|\\.next|\\.turbo|\\.yarn/cache)",
    kind: "directory",
  },
  { pattern: "go/pkg/mod", kind: "directory" },
  { pattern: "(.*/)?([^/]*\\.log|core|core\\.[0-9]+)", kind: "file" },
  { pattern: `\\.browser-profiles/(.*/)?(${alternatives(browserDirectories)})`, kind: "any" },
  { pattern: `\\.browser-profiles/(.*/)?(${alternatives(browserFiles)})`, kind: "entry" },
] as const;
const rules = exclusions.map((rule) => ({ ...rule, regex: new RegExp(`^${rule.pattern}$`) }));

export function shouldSkipPortableWorkspaceFile(relative: string, isDirectory = false): boolean {
  const segments = relative.replace(/^\.\//, "").split("/");
  return rules.some((rule) =>
    segments.some((_, index) => {
      const last = index === segments.length - 1;
      if (rule.kind === "file" && (!last || isDirectory)) return false;
      if (rule.kind === "directory" && last && !isDirectory) return false;
      if (rule.kind === "entry" && !last) return false;
      return rule.regex.test(segments.slice(0, index + 1).join("/"));
    }),
  );
}

export const CACHE_DIRECTORY_SIGNATURE = "Signature: 8a477f597d28d172789f06886806bc55";
export const MAX_CACHE_DIRECTORY_TAG_BYTES = 1024;
