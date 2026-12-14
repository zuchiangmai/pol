import { defineProperty, isNullable } from './cosmokit.js';
import { Context } from './context.js';
import { DisposableList, isObject, resolveConfig, symbols } from './utils.js';
function aggregate(name, errors) {
    if (!errors.length)
        return;
    const label = typeof name === 'symbol' ? String(name) : `"${name}"`;
    throw new AggregateError(errors, `one or more listeners of event ${label} failed`);
}
/** Event bus installed as `ctx.events`, whose dispatch and subscription methods are mixed onto `Context`. */
export class EventsService {
    ctx;
    _hooks = Object.create(null);
    constructor(ctx) {
        this.ctx = ctx;
        defineProperty(this, symbols.tracker, {
            property: 'ctx',
            noShadow: true,
        });
        this.on('internal/listener', function (name, listener, options) {
            if (name === 'internal/update' && !options.global) {
                const hooks = this.fiber['_hooks']['internal/update'] ??= new DisposableList();
                const method = options.prepend ? 'unshift' : 'push';
                return this.fiber.effect(() => {
                    let removed = false;
                    const dispose = hooks[method](function (config, next) {
                        return removed ? next() : listener.call(this, config, next);
                    });
                    return () => {
                        removed = true;
                        return dispose();
                    };
                }, 'ctx.on("internal/update")');
            }
        });
        this.on('internal/update', function (config, next) {
            const cbs = [...this['_hooks']['internal/update'] || []];
            const _next = () => {
                const cb = cbs.shift() ?? next;
                return cb.call(this, config, _next);
            };
            return _next();
        }, { global: true, prepend: true });
        this.on('internal/config', (fiber, next) => {
            return fiber.runtime ? resolveConfig(fiber.runtime, next()) : next();
        });
    }
    _isInactive(hook, isInternal) {
        return Boolean(hook.removed) || (!isInternal && hook.ctx.fiber['_draining']);
    }
    _resolve(type, args) {
        const thisArg = typeof args[0] === 'object' || typeof args[0] === 'function' ? args.shift() : null;
        const name = args.shift();
        const isInternal = typeof name === 'string' && name.startsWith('internal/');
        if (!isInternal && this._hooks['internal/dispatch']?.length) {
            this.emit('internal/dispatch', type, name, args, thisArg);
        }
        const filter = thisArg?.[Context.filter];
        const hooks = (this._hooks[name] || [])
            .filter(hook => !this._isInactive(hook, isInternal) && (hook.global || !filter || filter.call(thisArg, hook.ctx)));
        return [thisArg, hooks, name, isInternal];
    }
    /**
     * Resolve bound listener callbacks for an event dispatch.
     * @deprecated
     */
    dispatch(type, args) {
        const [thisArg, hooks, , isInternal] = this._resolve(type, args);
        return hooks.map(hook => (...args) => {
            if (this._isInactive(hook, isInternal)) {
                if (type === 'waterfall')
                    return args.at(-1)();
                return;
            }
            return Reflect.apply(hook.callback, thisArg, args);
        });
    }
    /** @see Context.parallel */
    async parallel(...args) {
        const [thisArg, hooks, name, isInternal] = this._resolve('parallel', args);
        const results = await Promise.allSettled(hooks.map(async (hook) => {
            if (!this._isInactive(hook, isInternal))
                return Reflect.apply(hook.callback, thisArg, args);
        }));
        const errors = results.filter((result) => result.status === 'rejected');
        aggregate(name, errors.map(error => error.reason));
    }
    /** @see Context.emit */
    emit(...args) {
        const [thisArg, hooks, name, isInternal] = this._resolve('emit', args);
        const errors = [];
        for (const hook of hooks) {
            if (this._isInactive(hook, isInternal))
                continue;
            try {
                const result = Reflect.apply(hook.callback, thisArg, args);
                if (isObject(result)) {
                    Promise.resolve(result).catch((error) => hook.ctx.logger.error(error));
                }
            }
            catch (error) {
                errors.push(error);
            }
        }
        aggregate(name, errors);
    }
    /** @see Context.serial */
    async serial(...args) {
        const [thisArg, hooks, , isInternal] = this._resolve('serial', args);
        for (const hook of hooks) {
            if (this._isInactive(hook, isInternal))
                continue;
            const result = await Reflect.apply(hook.callback, thisArg, args);
            if (!isNullable(result))
                return result;
        }
    }
    /** @see Context.bail */
    bail(...args) {
        const [thisArg, hooks, , isInternal] = this._resolve('bail', args);
        for (const hook of hooks) {
            if (this._isInactive(hook, isInternal))
                continue;
            const result = Reflect.apply(hook.callback, thisArg, args);
            if (!isNullable(result))
                return result;
        }
    }
    /** @see Context.waterfall */
    waterfall(...args) {
        const [thisArg, hooks, , isInternal] = this._resolve('waterfall', args);
        const inner = args.pop();
        let index = 0;
        const dispatch = () => {
            while (hooks[index] && this._isInactive(hooks[index], isInternal))
                index++;
            const hook = hooks[index++];
            if (!hook)
                return inner();
            let called = false;
            const next = () => {
                if (called)
                    throw new Error('next() called multiple times');
                called = true;
                return dispatch();
            };
            return Reflect.apply(hook.callback, thisArg, [...args, next]);
        };
        return dispatch();
    }
    register(label, name, callback, options) {
        const method = options.prepend ? 'unshift' : 'push';
        return this.ctx.fiber.effect(() => {
            const hooks = this._hooks[name] ??= [];
            const hook = { ctx: this.ctx, callback, ...options };
            hooks[method](hook);
            return () => this.unregister(name, hook);
        }, label);
    }
    unregister(name, hook) {
        hook.removed = true;
        const hooks = this._hooks[name];
        if (!hooks)
            return;
        const index = hooks.indexOf(hook);
        if (index >= 0) {
            hooks.splice(index, 1);
            if (!hooks.length)
                delete this._hooks[name];
            return true;
        }
    }
    /** @see Context.on */
    on(name, listener, options) {
        if (typeof options !== 'object') {
            options = { prepend: options };
        }
        // handle special events
        this.ctx.fiber.assertActive();
        listener = this.ctx.reflect['bind'](listener);
        const result = this.bail(this.ctx, 'internal/listener', name, listener, options);
        if (result)
            return result;
        const label = `ctx.on(${typeof name === 'string' ? JSON.stringify(name) : name.toString()})`;
        return this.register(label, name, listener, options);
    }
    /** @see Context.once */
    once(name, listener, options) {
        const dispose = this.on(name, function (...args) {
            dispose();
            return listener.apply(this, args);
        }, options);
        return dispose;
    }
}
