import { Dict } from './cosmokit.ts';
import { StandardSchemaV1 } from './standard-schema.ts';
import { Context } from './context.ts';
import { ComponentFiber, Fiber, PluginHandle } from './fiber.ts';
import { DisposableList, symbols } from './utils.ts';
export type Inject<M = Dict> = readonly (keyof M)[] | {
    readonly [K in keyof M]?: M[K];
};
export type InjectKey = keyof {
    [K in keyof Context & string as Context[K] extends {
        [symbols.metadata]: any;
    } ? K : never]: any;
};
/**
 * Decorator declaring a required service on a class component or class method.
 *
 * - On a class: adds `name` (with optional intercept metadata `config`) to the static `inject` map, preserving inheritance.
 * - On a method: defers execution through `ctx.inject()` during component initialization until the declared services are available.
 * @experimental
 */
export declare function Inject<K extends InjectKey>(name: K, config?: Context[K] extends {
    [symbols.metadata]: infer T;
} ? T : never): (value: any, decorator: ClassDecoratorContext<any> | ClassMethodDecoratorContext<any>) => void;
export declare namespace Inject {
    /**
     * Normalize an array, object or decorator-inherited `Inject` declaration into
     * a plain map from service name to intercept metadata (or `null`).
     * @experimental
     */
    function resolve(inject: Inject | null | undefined, result?: Dict): Dict;
}
export type Component<T = any> = Component.Function<T> | Component.Constructor<T> | Component.Object<T>;
export declare namespace Component {
    interface Base<T = any> {
        /** Display name used for fiber diagnostics and default logger names. */
        name?: string;
        /** Standard Schema validator applied to configuration before activation or update. */
        Config?: StandardSchemaV1<any, T>;
        /** Services required before the component activates. */
        inject?: Inject;
        provide?: string | string[];
        /** Service names whose intercept metadata the component declares it consumes. */
        intercept?: Dict<boolean>;
    }
    interface Transform<S, T> {
        schema?: true;
        Config: (config: S) => T;
    }
    interface Function<T = any> extends Base<T> {
        (ctx: Context, config: T): any;
    }
    interface Constructor<T = any> extends Base<T> {
        new (ctx: Context, config: T): any;
    }
    interface Object<T = any> extends Base<T> {
        apply(ctx: Context, config: T): any;
    }
    /**
     * Shared runtime record tracking all live fibers for a registered component callback.
     * @experimental
     */
    interface Runtime {
        /** Display name copied from the first registered component shape. */
        name?: string;
        /** Live fibers currently associated with this component runtime. */
        fibers: DisposableList<Fiber>;
        /** Executable function identifying this runtime in the registry. */
        callback: globalThis.Function;
        /** Standard Schema validator applied to each fiber's configuration. */
        Config?: StandardSchemaV1;
    }
    type Parameters<P> = P extends (ctx: Context, ...args: infer R) => any ? R : P extends new (ctx: Context, ...args: infer R) => any ? R : P extends {
        apply(ctx: Context, ...args: infer R): any;
    } ? R : never;
    type Config<P> = P extends Transform<infer S, any> ? S : Parameters<P>[0];
    type Instance<P> = P extends new (...args: any) => infer I ? I : P extends {
        apply: new (...args: any) => infer I;
    } ? I : void;
    type Args<P> = undefined extends Config<P> ? [config?: Config<P>] : [config: Config<P>];
}
export type { Component as Plugin };
/** Define an object component with contextual typing and preserved component shape. */
export declare function defineComponent<const P extends Component.Object>(component: P): P;
declare module './context.ts' {
    interface Context {
        /**
         * Run `callback` as a child component whenever all services in `deps` are
         * available, unloading and re-running it when a dependency changes.
         */
        inject(deps: Inject, callback: Component.Function<void>): PluginHandle;
        /**
         * Instantiate `component` in the current context and return its `Fiber`.
         * Awaiting the returned fiber waits until it settles; see `ComponentFiber.then()`.
         */
        use<P extends Component>(component: P, ...args: Component.Args<P>): ComponentFiber<Component.Instance<P>>;
        /** Await the registration to get the canonical Harness fiber. */
        plugin<P extends Component>(component: P, ...args: Component.Args<P>): PluginHandle;
    }
}
/** Component registry installed as `ctx.registry`, managing component runtimes and fiber instantiations. */
export declare class RegistryService {
    private ctx;
    private _counter;
    private _internal;
    private _aliases;
    constructor(ctx: Context);
    private get counter();
    /**
     * Extract the identifying executable function from `component`.
     * @returns the executable function, or `undefined` if `component` is invalid.
     * @experimental
     */
    resolve(component: Component): Function | undefined;
    private _forward;
    private _create;
    /**
     * Return the runtime record for `component` (following replacement aliases), or `undefined` if not registered.
     * @experimental
     */
    get(component: Component): Component.Runtime | undefined;
    /**
     * Return whether `component` (or its replacement alias) has a registered runtime.
     * @experimental
     */
    has(component: Component): boolean;
    private _unregister;
    delete(component: Component): Component.Runtime | undefined;
    /**
     * Replace `oldComponent` with `newComponent`, forwarding future references
     * and restarting all live fibers of `oldComponent` under `newComponent`.
     * @returns the live fibers that were reassigned.
     * @experimental
     */
    replace(oldComponent: Component, newComponent: Component): Fiber[];
    /**
     * Iterate the identifying callback functions of registered runtimes.
     * @experimental
     */
    keys(): MapIterator<Function>;
    /**
     * Iterate the registered `Component.Runtime` records.
     * @experimental
     */
    values(): MapIterator<Component.Runtime>;
    /**
     * Iterate `[callback, runtime]` pairs of registered runtimes.
     * @experimental
     */
    entries(): MapIterator<[Function, Component.Runtime]>;
    /**
     * Invoke `callback` for each registered runtime and its identifying callback.
     * @experimental
     */
    forEach(callback: (value: Component.Runtime, key: Function) => void): void;
    /** @see Context.inject */
    inject(inject: Inject, callback: Component.Function<void>): PluginHandle;
    plugin<P extends Component>(component: P, config?: any, options?: Fiber.Options | (() => string[])): PluginHandle;
    /**
     * @param options - lifecycle hooks and stack-capture options for the fiber.
     * @see Context.use
     */
    use<P extends Component>(component: P, config?: any, options?: Fiber.Options): ComponentFiber<Component.Instance<P>>;
    private _prepare;
}
