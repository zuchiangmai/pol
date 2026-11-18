import { Context, Service, ValidationError } from 'cordis';
import { defineProperty } from './cosmokit.js';
import { Entry } from './config/entry.js';
import { EntryGroup } from './config/group.js';
import isolate from './config/isolate.js';
import { EntryTree } from './config/tree.js';
import { interpolate } from './config/utils.js';
import { getInternalLoader, unwrapExports } from './internal.js';
export * from './config/entry.js';
export * from './config/group.js';
export * from './config/isolate.js';
export * from './config/tree.js';
export * from './config/utils.js';
export class Loader extends EntryTree {
    config;
    // pol change V3: no `process` in the browser.
    envData = globalThis.process?.env?.CORDIS_SHARED
        ? JSON.parse(globalThis.process.env.CORDIS_SHARED)
        : { startTime: Date.now() };
    name = 'loader';
    internal = getInternalLoader();
    constructor(ctx, config = {}) {
        super(ctx);
        this.config = config;
        if (config.baseUrl) {
            this.ctx.baseUrl = config.baseUrl;
        }
        const self = this;
        defineProperty(this, Service.tracker, {
            associate: 'loader',
            property: 'ctx',
            noShadow: true,
        });
        ctx.reflect.provide('loader', this, this[Service.check]);
        // the source config each entry fiber last resolved
        const sources = new WeakMap();
        // Registered before the built-in validation listener, so validation
        // failures can be traced to the config source. A config passed in at
        // runtime is not written anywhere yet, so its failures are left as is.
        ctx.on('internal/config', (fiber, next) => {
            if (!fiber.entry || fiber.parent.fiber?.entry === fiber.entry)
                return next();
            try {
                return next();
            }
            catch (error) {
                if (ValidationError.is(error) && sources.get(fiber) === fiber.entry.options.config) {
                    fiber.entry.traceValidation(error);
                }
                throw error;
            }
        }, { prepend: true });
        // Registered after the built-in validation listener, so interpolation runs
        // on the source config and validation sees the interpolated result.
        ctx.on('internal/config', (fiber, next) => {
            const config = next();
            // nested components inherit `entry` through the context prototype chain;
            // only the entry's own fiber carries the entry config
            if (!fiber.entry || fiber.parent.fiber?.entry === fiber.entry)
                return config;
            sources.set(fiber, config);
            // a group's config is the entry list itself, which the loader mutates in
            // place and identifies by reference
            if (fiber.runtime.callback[EntryGroup.key])
                return config;
            return interpolate(fiber.ctx, config, fiber.entry.trace, ['config']);
        });
        ctx.on('internal/commit', (fiber, config) => {
            if (!fiber.entry || fiber.parent.fiber?.entry === fiber.entry)
                return;
            const unparse = fiber.runtime?.Config?.['simplify'];
            const { entry } = fiber;
            const legacy = { ...entry.options };
            entry.options.config = unparse ? unparse(config) : config;
            entry.parent.tree.commit({ id: entry.options.id, group: entry.parent, options: entry.options, legacy });
        });
        ctx.on('internal/update', function (config, next) {
            if (!this.entry || this.parent.fiber?.entry === this.entry)
                return next();
            self.showLog(this.entry, 'reload');
            return next();
        }, { global: true });
        ctx.on('internal/status', (fiber) => {
            if (!Entry.isOuter(fiber) || fiber.state !== 5 /* FiberState.UNLOADING */)
                return;
            const entry = fiber.parent[Entry.key];
            // dependency loss unloads the outer fiber without `entry.dispose()`;
            // the uid check skips an outer fiber that has been replaced
            if (entry.outerFiber?.uid === fiber.uid)
                entry._verdict = undefined;
        });
        ctx.on('internal/plugin', (fiber) => {
            // 1. set `fiber.entry`
            // the inner fiber, not the outer one, is the entry's root
            if (fiber.parent[Entry.key] && !fiber.entry && !Entry.isOuter(fiber)) {
                fiber.entry = fiber.parent[Entry.key];
            }
            // 2. handle self-dispose
            // We only care about `ctx.fiber.dispose()`, so we need to filter out other cases.
            // case 1: fiber is created
            if (fiber.uid)
                return;
            // case 2: fiber is not tracked by loader
            if (!fiber.entry)
                return;
            // case 3: fiber is a child component under the entry (not the entry's root fiber)
            if (fiber.parent.fiber?.entry === fiber.entry)
                return;
            // case 4: the entry's tree is being disposed
            if (!fiber.entry.parent.tree.ctx.fiber.uid)
                return;
            const { entry } = fiber;
            this.showLog(entry, 'unload');
            // case 5: the entry's parent is being unloaded, which takes the entry with it
            // (the parent may still be registered, e.g. when it has lost a dependency)
            if (fiber.parent.fiber.state === 5 /* FiberState.UNLOADING */)
                return;
            // case 6: the entry is being removed by the loader (`EntryGroup.remove`
            // unregisters it before disposing the fiber)
            if (entry.parent.tree.store[entry.options.id] !== entry)
                return;
            // case 7: fiber is disposed by loader behavior through `entry.dispose()`,
            // such as config file update, ancestor group disable, rebuild
            if (entry._disposing)
                return;
            const legacy = { ...entry.options };
            entry.options.disabled = true;
            entry._verdict = true;
            entry.parent.tree.commit({ id: entry.options.id, group: entry.parent, options: entry.options, legacy });
            if (entry.outerFiber)
                entry.dispose();
        });
        ctx.use(isolate);
    }
    commit(_change) {
        // the root tree lives in memory only; there is nothing to persist to
    }
    [Service.check]() {
        const config = Service.prototype[Service.resolveIntercept].call(this);
        if (config.await && this.getTasks().length)
            return false;
        return true;
    }
    showLog(entry, type) {
        if (entry.options.group || !entry.parent.tree.enableLogs)
            return;
        this.ctx[Context.root].logger?.('loader').info('%s component %C', type, entry.options.name);
    }
    locate(fiber = this.ctx.fiber) {
        while (1) {
            if (fiber.entry)
                return fiber.entry.id;
            const next = fiber.parent.fiber;
            if (fiber === next)
                return;
            fiber = next;
        }
    }
    unwrapExports(exports) {
        return unwrapExports(exports);
    }
}
export default Loader;
