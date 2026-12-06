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
export function importModule(name, baseUrl, getStack) {
    return composeError(async (info) => {
        info.offset += 3;
        if (importer)
            return await importer(name, baseUrl, {});
        return await import(__rewriteRelativeImportExtension(/* @vite-ignore */ name.startsWith('.') && baseUrl ? new URL(name, baseUrl).href : name));
    }, getStack);
}
