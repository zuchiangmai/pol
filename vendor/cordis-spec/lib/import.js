var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { composeError } from 'cordis';
import { builtin } from './builtin.js';
const getProcess = () => globalThis.process;
// A Windows drive-letter path, e.g. `C:\app\component.js` or `C:/app/component.js`.
const driveLetter = /^[A-Za-z]:[\\/]/;
// Node names the modules only in the message:
// `Cannot find (module|package) '<target>' imported from <parent>`
function parseNotFound(error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND' || typeof error.message !== 'string')
        return;
    const [first, ...hints] = error.message.split('\n');
    const match = first.match(/^(Cannot find (?:module|package) '.*') imported from (.*)$/);
    if (match)
        return { description: match[1], parent: match[2], hints };
}
// A host such as Vite names the parent with forward slashes on Windows.
function toPath(url) {
    try {
        const nodeUrl = builtin('node:url');
        const nodePath = builtin('node:path');
        if (url.startsWith('file:') && nodeUrl)
            return nodeUrl.fileURLToPath(url);
        return nodePath ? nodePath.normalize(url) : url;
    }
    catch {
        return url;
    }
}
export class ModuleNotFoundError extends Error {
    specifier;
    name = 'ModuleNotFoundError';
    code = 'ERR_MODULE_NOT_FOUND';
    constructor(specifier, message) {
        super(message);
        this.specifier = specifier;
    }
}
/**
 * Get the importer of Node's internal ESM loader, through `--expose-internals`
 * or `node-addon-require-builtin`, or `undefined` when it is unreachable.
 */
function resolveImporter() {
    const nodeModule = builtin('node:module');
    const proc = getProcess();
    if (!nodeModule || !proc)
        return;
    const require = nodeModule.createRequire(import.meta.url);
    const id = 'internal/modules/esm/loader';
    let internal;
    if (proc.execArgv?.includes('--expose-internals')) {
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
        return loader.import.bind(loader);
}
// `null` until resolved
let importer = null;
/** The importer through which components are imported, if any. */
export function getImporter() {
    if (importer === null)
        importer = resolveImporter();
    return importer;
}
/**
 * Replace the importer; `undefined` imports with the dynamic `import()`.
 * @returns the previous importer.
 */
export function setImporter(value) {
    const previous = getImporter();
    importer = value;
    return previous;
}
/** Get the component exported by a module namespace. */
export function unwrapExports(exports) {
    if (exports === null || exports === undefined)
        return exports;
    exports = exports.default ?? exports;
    // https://github.com/evanw/esbuild/issues/2623
    // https://esbuild.github.io/content-types/#default-interop
    if (!exports?.__esModule)
        return exports;
    return exports.default ?? exports;
}
/**
 * Import the module named by a spec. A relative name is resolved against
 * `baseUrl`, which defaults to the working directory. A bare name is resolved
 * from `baseUrl` through the importer, and otherwise from this package.
 */
export function importModule(name, baseUrl, getStack) {
    const proc = getProcess();
    const nodeUrl = builtin('node:url');
    if (proc?.platform === 'win32' && nodeUrl && driveLetter.test(name)) {
        name = nodeUrl.pathToFileURL(name).href;
    }
    let parent;
    return composeError(async (info) => {
        info.offset += 3;
        const current = getImporter();
        const anchor = baseUrl ?? (proc?.cwd && nodeUrl ? nodeUrl.pathToFileURL(proc.cwd() + '/').href : undefined);
        if (current) {
            parent = anchor;
            return await current(name, baseUrl, {});
        }
        else {
            parent = import.meta.url;
            return await import(__rewriteRelativeImportExtension(/* @vite-ignore */ name.startsWith('.') ? new URL(name, anchor).href : name));
        }
    }, getStack).catch((error) => {
        const notFound = parseNotFound(error);
        if (!notFound)
            throw error;
        if (!parent || toPath(notFound.parent) !== toPath(parent))
            throw error;
        const result = new ModuleNotFoundError(name, [notFound.description, ...notFound.hints].join('\n'));
        const frames = getStack?.() ?? [];
        if (frames.length)
            result.stack = [`${result.name}: ${result.message}`, ...frames].join('\n');
        throw result;
    });
}
