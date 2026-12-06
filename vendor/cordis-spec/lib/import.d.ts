export declare class ModuleNotFoundError extends Error {
    specifier: string;
    name: string;
    code: string;
    constructor(specifier: string, message: string);
}
/** The `import` method of Node's internal ESM loader. */
export type Importer = (specifier: string, parentURL: string | undefined, importAttributes: Record<string, string>) => Promise<any>;
/** The importer through which components are imported, if any. */
export declare function getImporter(): Importer | undefined;
/**
 * Replace the importer; `undefined` imports with the dynamic `import()`.
 * @returns the previous importer.
 */
export declare function setImporter(value: Importer | undefined): Importer | undefined;
/** Get the component exported by a module namespace. */
export declare function unwrapExports(exports: any): any;
/**
 * Import the module named by a spec. A relative name is resolved against
 * `baseUrl`, which defaults to the working directory. A bare name is resolved
 * from `baseUrl` through the importer, and otherwise from this package.
 */
export declare function importModule(name: string, baseUrl?: string, getStack?: () => string[]): Promise<any>;
