import { Context } from 'cordis';
import { Spec, SpecConfig, SpecHost } from './index.ts';
export declare function isObject(value: unknown): value is Record<string, unknown>;
/** Call a method of `host`, logging a thrown error or a rejection without waiting for it. */
export declare function callHost<A extends any[]>(host: SpecHost, method: ((this: SpecHost, ...args: A) => unknown) | undefined, ...args: A): void;
declare const kDetached: unique symbol;
declare module 'cordis' {
    interface Fiber {
        [kDetached]?: true;
    }
}
/**
 * Realizes `disabled`, `intercept`, `name` and `config` of a declaration in
 * its evaluation context. It registers itself as `spec._runtime`, and reads the
 * latest declaration from `spec.config` on construction.
 */
export declare class SpecRuntime {
    ctx: Context;
    spec: Spec;
    config: SpecConfig;
    private _disabled?;
    private _intercept?;
    private _importTask?;
    private _failure?;
    private _updateTask?;
    private _updateFailed;
    constructor(ctx: Context);
    update(next: SpecConfig): void;
    private _commitVolatile;
    dispose(): Promise<any> | undefined;
    private _getFiber;
    private _traceValidation;
    private _traceImport;
    private _report;
    private _commit;
    private _pending;
    private _fail;
    private _resolveDisabled;
    private _resolveIntercept;
    private _stop;
    private _import;
    private _start;
}
export {};
