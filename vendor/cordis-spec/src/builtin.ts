// pol patch (Browser-safe module resolution via SpecHost, README.md):
// Node built-in modules are reached at runtime via process.getBuiltinModule,
// never imported when @cordisjs/spec loads, so @cordisjs/spec runs cleanly in browsers.

export function builtin<T>(id: string): T | undefined {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule
  return get?.(id) as T | undefined
}
