import { builtin } from './builtin.js';
/**
 * Get Node's internal ESM loader, through `--expose-internals` or
 * `node-addon-require-builtin`.
 * @returns the loader, or `undefined` when it is unreachable.
 */
export function getInternalLoader() {
    // pol change V3: node:module at run time; none in the browser.
    const nodeModule = builtin('node:module');
    if (!nodeModule)
        return;
    const require = nodeModule.createRequire(import.meta.url);
    const id = 'internal/modules/esm/loader';
    let internal;
    if (process.execArgv.includes('--expose-internals')) {
        try {
            internal = require(id);
        }
        catch { }
    }
    if (!internal) {
        try {
            internal = require('node-addon-require-builtin').requireBuiltin(id);
        }
        catch { }
    }
    const loader = internal?.getOrInitializeCascadedLoader?.();
    if (typeof loader?.import === 'function')
        return loader;
}
/** Get the component exported by a module namespace. */
export function unwrapExports(exports) {
    if (exports === null || exports === undefined)
        return exports;
    exports = exports.default ?? exports;
    // https://github.com/evanw/esbuild/issues/2623
    // https://esbuild.github.io/content-types/#default-interop
    if (!exports.__esModule)
        return exports;
    return exports.default ?? exports;
}
