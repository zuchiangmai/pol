import { Dict } from './cosmokit.ts';
import { EventsService } from './events.ts';
import { LoggerService } from './logger.ts';
import { ReflectService } from './reflect.ts';
import { InjectKey, RegistryService } from './registry.ts';
import { symbols } from './utils.ts';
import './fiber.ts';
/**
 * The properties `N:foo` of `C`, as the properties `foo` of an object.
 * Properties whose remaining names contain a colon are excluded.
 */
export type Namespace<C, N extends string> = {
    [K in keyof C as K extends `${N}:${infer R}` ? R extends `${string}:${string}` ? never : R : never]: C[K];
};
export interface Context {
    /** The root context of the application, shared by all child contexts. */
    [symbols.root]: this;
    baseUrl?: string;
    /** Isolation map from service name to realm symbol. */
    [symbols.isolate]: Dict<symbol>;
    /** Interception map from service name to interception metadata. */
    [symbols.intercept]: Dict;
    /** Event bus service. */
    events: EventsService;
    /** Logging service. */
    logger: LoggerService;
    /** Reflection service backing the context proxy. */
    reflect: ReflectService;
    /** Component registry service. */
    registry: RegistryService;
    /** Namespace proxy exposing `std:*` services. */
    std: Namespace<this, 'std'>;
}
/** The context through which a component interacts with its environment. */
export declare class Context {
    /** Symbol key for the root context (`ctx[Context.root]`). */
    static readonly root: unique symbol;
    /** Harness metadata for a registered effect and its children. */
    static readonly effect: unique symbol;
    /**
     * Symbol key for a context's listener filter predicate consulted during event dispatch.
     * @experimental
     */
    static readonly filter: unique symbol;
    /** Symbol key for the service isolation map (`ctx[Context.isolate]`). */
    static readonly isolate: unique symbol;
    /** Symbol key for the service interception map (`ctx[Context.intercept]`). */
    static readonly intercept: unique symbol;
    /** Test whether `value` is a Cordis context, including across realms and separate copies of `cordis`. */
    static is(value: any): value is Context;
    /** Create a root context with the built-in services installed. */
    constructor();
    /**
     * Create a child context inheriting from this context with own properties of
     * `meta` shadowing inherited ones, without mutating the parent.
     */
    extend(meta?: {}): this;
    /**
     * Create a child context with an isolated realm for service `name`.
     *
     * - Reads, writes and provisions of `name` beneath the returned context resolve against `label` (a fresh unique symbol when omitted).
     * - Passing the same `label` to separate `isolate()` calls joins their realms.
     */
    isolate(name: string, label?: symbol): this;
    /**
     * Create a child context that adds interception metadata for service `name`
     * for components instantiated beneath it, without mutating the parent.
     */
    intercept<K extends InjectKey>(name: K, config: Context[K] extends {
        [symbols.metadata]: infer T;
    } ? T : never): this;
    intercept(name: string, config: any): this;
}
