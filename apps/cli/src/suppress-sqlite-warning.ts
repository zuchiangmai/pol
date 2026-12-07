let installed = false;

export function isSqliteExperimentalWarning(warning: string | Error, typeOrOptions?: unknown): boolean {
  const message = typeof warning === "string" ? warning : warning.message;
  if (!message.includes("SQLite")) return false;
  const warningType =
    typeof typeOrOptions === "string"
      ? typeOrOptions
      : typeOrOptions !== null &&
          typeof typeOrOptions === "object" &&
          "type" in typeOrOptions &&
          typeof (typeOrOptions as { readonly type?: unknown }).type === "string"
        ? (typeOrOptions as { readonly type: string }).type
        : warning instanceof Error
          ? warning.name
          : "";
  return warningType === "ExperimentalWarning";
}

function installSqliteWarningFilter(): void {
  if (installed) return;
  installed = true;
  const originalEmitWarning = process.emitWarning;
  const wrapped: typeof process.emitWarning = function emitWarning(warning: string | Error, ...rest: unknown[]): void {
    if (isSqliteExperimentalWarning(warning, rest[0])) return;
    Reflect.apply(originalEmitWarning, process, [warning, ...rest]);
  };
  process.emitWarning = wrapped;
}

installSqliteWarningFilter();
