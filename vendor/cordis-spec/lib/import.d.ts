export declare class ModuleNotFoundError extends Error {
    specifier: string;
    name: string;
    code: string;
    constructor(specifier: string, message: string);
}
export type Importer = (specifier: string, parentURL: string | undefined, importAttributes: Record<string, string>) => Promise<any>;
export declare function getImporter(): Importer | undefined;
export declare function setImporter(value: Importer | undefined): Importer | undefined;
/** Get the component exported by a module namespace. */
export declare function unwrapExports(exports: any): any;
export declare function importModule(name: string, baseUrl?: string, getStack?: () => string[]): Promise<any>;
