// pol patch (Browser-safe module resolution via SpecHost, README.md):
// Node built-in modules are reached at runtime via process.getBuiltinModule,
// never imported when @cordisjs/spec loads, so @cordisjs/spec runs cleanly in browsers.
export function builtin(id) {
    const get = globalThis.process?.getBuiltinModule;
    return get?.(id);
}
