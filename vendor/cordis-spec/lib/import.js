var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { composeError } from 'cordis';
export class ModuleNotFoundError extends Error {
    specifier;
    name = 'ModuleNotFoundError';
    code = 'ERR_MODULE_NOT_FOUND';
    constructor(specifier, message) {
        super(message);
        this.specifier = specifier;
    }
}
let importer;
export function getImporter() {
    return importer;
}
export function setImporter(value) {
    const previous = importer;
    importer = value;
    return previous;
}
/** Get the component exported by a module namespace. */
export function unwrapExports(exports) {
    if (exports === null || exports === undefined)
        return exports;
    exports = exports.default ?? exports;
    if (!exports?.__esModule)
        return exports;
    return exports.default ?? exports;
}
function defaultBase() {
    const runtime = globalThis.process;
    if (!runtime?.cwd)
        return import.meta.url;
    const base = new URL('file:///');
    base.pathname = runtime.cwd().replace(/\\/g, '/').replace(/%/g, '%25') + '/';
    return base.href;
}
function asPath(path) {
    if (!path.startsWith('file:'))
        return path.replace(/\\/g, '/');
    return decodeURIComponent(new URL(path).pathname).replace(/^\/(?=[a-z]:\/)/i, '');
}
export function importModule(name, baseUrl, getStack) {
    const anchor = baseUrl ?? defaultBase();
    const parent = importer ? anchor : import.meta.url;
    return composeError(async (info) => {
        info.offset += 3;
        if (importer)
            return await importer(name, baseUrl, {});
        return await import(__rewriteRelativeImportExtension(/* @vite-ignore */ name.startsWith('.') ? new URL(name, anchor).href : name));
    }, getStack).catch((error) => {
        if (!(error instanceof Error) || Reflect.get(error, 'code') !== 'ERR_MODULE_NOT_FOUND')
            throw error;
        const [first, ...hints] = error.message.split('\n');
        const match = first.match(/^(Cannot find (?:module|package) '.*') imported from (.*)$/);
        if (!match || asPath(match[2]) !== asPath(parent))
            throw error;
        const result = new ModuleNotFoundError(name, [match[1], ...hints].join('\n'));
        const frames = getStack?.() ?? [];
        if (frames.length)
            result.stack = [`${result.name}: ${result.message}`, ...frames].join('\n');
        throw result;
    });
}
