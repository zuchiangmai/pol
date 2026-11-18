// pol change V3 (README.md): Node modules are reached at run time through
// process.getBuiltinModule, never imported when the loader loads, so the
// loader also runs in the browser. Undefined where there is no Node.

export function builtin<T>(id: string): T | undefined {
  const get = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule
  return get?.(id) as T | undefined
}
