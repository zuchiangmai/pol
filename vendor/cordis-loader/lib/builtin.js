// pol change V3 (README.md): Node modules are reached at run time through
// process.getBuiltinModule, never imported when the loader loads, so the
// loader also runs in the browser. Undefined where there is no Node.
export function builtin(id) {
    const get = globalThis.process?.getBuiltinModule;
    return get?.(id);
}
