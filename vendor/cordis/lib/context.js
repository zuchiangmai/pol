import { EventsService } from './events.js';
import { LoggerService } from './logger.js';
import { ReflectService } from './reflect.js';
import { RegistryService } from './registry.js';
import { getTraceable, symbols } from './utils.js';
import { ComponentFiber } from './fiber.js';
/** The context through which a component interacts with its environment. */
export class Context {
    /** Symbol key for the root context (`ctx[Context.root]`). */
    static root = symbols.root;
    /** Harness metadata for a registered effect and its children. */
    static effect = symbols.effect;
    /**
     * Symbol key for a context's listener filter predicate consulted during event dispatch.
     * @experimental
     */
    static filter = symbols.filter;
    /** Symbol key for the service isolation map (`ctx[Context.isolate]`). */
    static isolate = symbols.isolate;
    /** Symbol key for the service interception map (`ctx[Context.intercept]`). */
    static intercept = symbols.intercept;
    /** Test whether `value` is a Cordis context, including across realms and separate copies of `cordis`. */
    static is(value) {
        return !!value?.[Context.is];
    }
    static {
        Context.is[Symbol.toPrimitive] = () => Symbol.for('cordis.is');
        Context.prototype[Context.is] = true;
    }
    /** Create a root context with the built-in services installed. */
    constructor() {
        this[symbols.isolate] = Object.create(null);
        this[symbols.intercept] = Object.create(null);
        const self = new Proxy(this, ReflectService['handler']);
        this[symbols.root] = self;
        this.baseUrl = undefined;
        this.fiber = new ComponentFiber(self, {}, Object.create(null), null);
        this.reflect = new ReflectService(self);
        this.registry = new RegistryService(self);
        this.events = new EventsService(self);
        this.logger = new LoggerService(self);
        this.reflect.namespace('std');
        this.fiber._disposables.drain();
        return self;
    }
    [Symbol.for('nodejs.util.inspect.custom')]() {
        return `Context <${this.fiber.name}>`;
    }
    /**
     * Create a child context inheriting from this context with own properties of
     * `meta` shadowing inherited ones, without mutating the parent.
     */
    extend(meta = {}) {
        const shadow = Reflect.getOwnPropertyDescriptor(this, symbols.shadow)?.value;
        const self = Object.create(getTraceable(this, this));
        for (const prop of Reflect.ownKeys(meta)) {
            Object.defineProperty(self, prop, Reflect.getOwnPropertyDescriptor(meta, prop));
        }
        if (!shadow)
            return self;
        return Object.assign(Object.create(self), { [symbols.shadow]: shadow });
    }
    /**
     * Create a child context with an isolated realm for service `name`.
     *
     * - Reads, writes and provisions of `name` beneath the returned context resolve against `label` (a fresh unique symbol when omitted).
     * - Passing the same `label` to separate `isolate()` calls joins their realms.
     */
    isolate(name, label) {
        const shadow = Object.create(this[symbols.isolate]);
        shadow[name] = label ?? Symbol(name);
        return this.extend({ [symbols.isolate]: shadow });
    }
    intercept(name, config) {
        const intercept = Object.create(this[symbols.intercept]);
        intercept[name] = config;
        return this.extend({ [symbols.intercept]: intercept });
    }
}
