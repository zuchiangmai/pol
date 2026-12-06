import { Context, Fiber, Inject } from 'cordis';
import type { StandardSchemaV1 } from './standard-schema.ts';
import { Dict } from './cosmokit.ts';
import { JsExpr, SourceLocation } from './expression.ts';
export * from './expression.ts';
export { getImporter, setImporter, unwrapExports } from './import.ts';
export type { Importer } from './import.ts';
declare module 'cordis' {
    interface Context {
        [Spec.key]?: Spec;
        [Spec.hostKey]?: SpecHost;
    }
}
export interface SpecConfig {
    id?: string;
    name: string;
    config?: any;
    disabled?: boolean | JsExpr | null;
    intercept?: Dict | null;
    inject?: Inject | JsExpr | null;
    isolate?: Dict<true | string> | null;
}
/** The capabilities that a container provides to the specs within its context through `ctx[Spec.hostKey]`. */
export interface SpecHost {
    /** Host context whose `logger` reports errors and whose optional `std.fs` resolves relative `name` values. */
    ctx: Context;
    /** Resolve and load a component module for this tree; falls back to `importModule` when omitted. */
    import?(name: string, baseUrl?: string, getStack?: () => string[]): Promise<unknown>;
    /** Locate a value (or an offset inside a JS expression) of the declaration of `spec` in its source. */
    locate?(spec: Spec, path: PropertyKey[], offset?: number): SourceLocation | undefined;
    /** Report a lifecycle step of the inner fiber of `spec`. */
    report?(type: 'apply' | 'reload' | 'unload', fiber: Fiber, spec: Spec): void;
    /**
     * Persist a change written back by the component of `spec`:
     * - `{ config }` for a self-update;
     * - `{ disabled: true }` for a self-disposal.
     */
    commit?(spec: Spec, patch: Partial<SpecConfig>): void;
    /** Register `spec`, called on its construction. */
    attach?(spec: Spec): void;
    /** Notify that `spec` is unloading, where `task` settles once it has unloaded. */
    detach?(spec: Spec, task: Promise<void>): void;
    /** Wait until every declaration of the host has settled. */
    settle?(): Promise<void>;
}
export declare function validateSpecConfig(value: unknown): StandardSchemaV1.Issue[];
/**
 * Realizes the declaration of a component within the lifecycle of its spec fiber,
 * and exposes `update()` and `settle()` for reconciling and awaiting it.
 */
export declare class Spec {
    config: SpecConfig;
    static readonly key: unique symbol;
    static readonly hostKey: unique symbol;
    static Config: StandardSchemaV1<SpecConfig>;
    /** The host of this spec, read from `ctx[Spec.hostKey]` on construction. */
    readonly host: SpecHost;
    /**
     * The context of this declaration, which is the isolation boundary: it owns
     * the isolate map of the declaration, and its `fiber` is the spec fiber.
     */
    ctx: Context;
    private _baseUrl?;
    /** The local realm: the symbol of each service isolated with `true`. */
    private _realm;
    /** The resolved `inject`. */
    private _inject?;
    private _runtime?;
    /** The fiber that declares the services of `inject`, present whenever `_inject` is non-empty. */
    private _outerFiber?;
    private _innerFiber?;
    private _failure?;
    private _locate?;
    constructor(ctx: Context, config: SpecConfig);
    /** The outer dependency fiber of this declaration, when `inject` is non-empty. */
    get outerFiber(): Fiber | undefined;
    /** The live inner component fiber of this declaration, or `undefined` while unloaded. */
    get innerFiber(): Fiber | undefined;
    /** The resolved service injection map of this declaration. */
    get resolvedInject(): Readonly<Dict>;
    /** Update the declaration through the spec fiber. */
    update(options: SpecConfig, noCommit?: boolean): Promise<void>;
    private _getStack;
    private _update;
    private _resolveInject;
    private _start;
    private _stop;
    private _updateIsolate;
    /** The pending work of this declaration, or `undefined` when it is idle. */
    get inertia(): Promise<unknown> | undefined;
    /** Wait until all pending work of this spec and its inner fiber have settled. */
    settle(): Promise<void>;
}
declare const _default: {
    name: string;
    Config: StandardSchemaV1<SpecConfig, SpecConfig>;
    apply(ctx: Context, config: SpecConfig): void;
};
export default _default;
