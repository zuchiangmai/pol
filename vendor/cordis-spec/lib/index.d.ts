import { Context, Fiber, Inject } from 'cordis';
import type { StandardSchemaV1 } from './standard-schema.ts';
import { Dict } from './cosmokit.ts';
import { JsExpr, SourceLocation } from './expression.ts';
export { equalExceptVolatile } from './diff.ts';
export { evaluate, interpolate, isJsExpr, isRawValue } from './expression.ts';
export type { JsExpr, RawValue, SourceLocation } from './expression.ts';
export { getImporter, setImporter, unwrapExports } from './import.ts';
export type { Importer } from './import.ts';
declare module 'cordis' {
    interface Context {
        /**
         * Active `Spec` instance bound to this context, if any.
         * @experimental
         */
        [Spec.key]?: Spec;
        /**
         * Host capabilities provided to specs within this context.
         * @experimental
         */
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
/**
 * The capabilities that a container provides to the specs within its context through `ctx[Spec.hostKey]`.
 * @experimental
 */
export interface SpecHost {
    /** Host context whose `std:fs` resolves relative `name` values and whose `logger` reports errors. */
    ctx: Context;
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
/**
 * Validate `value` against the `SpecConfig` structure and return any Standard Schema issues.
 * @experimental
 */
export declare function validateSpecConfig(value: unknown): StandardSchemaV1.Issue[];
/**
 * Realizes the declaration of a component within the lifecycle of its spec fiber,
 * and exposes `update()` and `settle()` for reconciling and awaiting it.
 */
export declare class Spec {
    config: SpecConfig;
    /**
     * Context property symbol binding a `Spec` instance to its fiber context.
     * @experimental
     */
    static readonly key: unique symbol;
    /**
     * Context property symbol providing a `SpecHost` to descendant specs.
     * @experimental
     */
    static readonly hostKey: unique symbol;
    /** Standard Schema validator for `SpecConfig`. */
    static Config: StandardSchemaV1<SpecConfig>;
    /** The host of this spec, read from `ctx[Spec.hostKey]` on construction. */
    readonly host: SpecHost;
    /**
     * The context of this declaration, which is the isolation boundary: it owns
     * the isolate map of the declaration, and its `fiber` is the spec fiber.
     * @experimental
     */
    ctx: Context;
    private _baseUrl?;
    /** The local realm: the symbol of each service isolated with `true`. */
    private _realm;
    /** The resolved `inject`. */
    private _inject?;
    /**
     * The current `SpecRuntime`, which is constructed
     * - by the `apply` of the outer fiber, if there is one, and is absent until then;
     * - otherwise, on `ctx` by `_start()`.
     */
    private _runtime?;
    /** The fiber that declares the services of `inject`, present whenever `_inject` is non-empty. */
    private _outerFiber?;
    /**
     * The inner fiber of this declaration:
     * - while its `uid` is non-null, it is live and belongs to `_runtime`;
     * - otherwise, it is unloading, and is cleared once it settles.
     */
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
    /**
     * The frames of this declaration: the frame located by the host, if any,
     * followed by the frames of the spec fiber.
     */
    private _getStack;
    private _update;
    /** Evaluate `inject` into `_inject`, and return whether the set of names is unchanged. */
    private _resolveInject;
    private _start;
    private _stop;
    /**
     * Apply `isolate` to the isolation boundary: swap its isolate map, transfer
     * the impls that go with the boundary, and notify the affected fibers.
     * The change is completed synchronously, so that a later change of the
     * isolation computes its diff from a consistent registry.
     */
    private _updateIsolate;
    /** The pending work of this declaration, or `undefined` when it is idle. */
    get inertia(): Promise<unknown> | undefined;
    /** Wait until all pending work of this spec and its inner fiber have settled. */
    settle(): Promise<void>;
}
export default Spec;
