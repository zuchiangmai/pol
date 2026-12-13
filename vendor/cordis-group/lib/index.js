import { deepEqual } from './cosmokit.js';
import { isRawValue, Spec, validateSpecConfig } from '@cordisjs/spec';
function validateGroupConfig(value) {
    if (!Array.isArray(value))
        return [{ message: 'group config must be an array', path: [] }];
    const issues = [];
    const counts = new Map();
    for (const decl of value)
        counts.set(decl?.id, (counts.get(decl?.id) ?? 0) + 1);
    // indexed, so that the holes of a sparse array are reported
    for (let index = 0; index < value.length; index++) {
        const decl = value[index];
        for (const { message, path } of validateSpecConfig(decl)) {
            issues.push({ message, path: [index, ...path ?? []] });
        }
        if (!decl || typeof decl !== 'object')
            continue;
        if (decl.id === undefined || decl.id === null) {
            issues.push({ message: 'id is required', path: [index, 'id'] });
        }
        else if (typeof decl.id === 'string' && counts.get(decl.id) > 1) {
            issues.push({ message: `duplicate id ${decl.id}`, path: [index, 'id'] });
        }
    }
    return issues;
}
/**
 * Realizes a list of declarations, each by a child spec identified by its `id`,
 * under the spec host provided by the context.
 */
export class Group {
    ctx;
    config;
    /** @internal */
    static key = Symbol.for('cordis.group');
    /** Standard Schema validator for a group's `SpecConfig[]` declarations. */
    static Config = {
        '~standard': {
            version: 1,
            vendor: 'cordis',
            validate(value) {
                const issues = validateGroupConfig(value);
                return issues.length ? { issues } : { value: value };
            },
        },
    };
    /** The spec fiber of each child, by `id`. */
    _children = new Map();
    /** The unloading of the spec fibers of the removed children. */
    _dying = new Set();
    /** Incremented on every reconciliation and write-back. */
    _revision = 0;
    constructor(ctx, config) {
        this.ctx = ctx;
        this.config = config;
        if (!ctx[Spec.hostKey])
            throw new TypeError('spec host is not available on the context');
        // on the context of the group fiber, so that `fiber.ctx[Group.key]` reads it
        ctx[Group.key] = this;
        // the fiber of a removed child no longer belongs to the group fiber, which waits for it here
        ctx.effect(() => async () => {
            if (ctx[Group.key] === this)
                delete ctx[Group.key];
            await Promise.allSettled(this._dying);
        }, 'group');
        this.config = [];
        ctx.on('internal/update', (next) => {
            this._update(next);
        });
        this._update(config);
    }
    _update(next) {
        const prev = new Map(this.config.map(decl => [decl.id, decl]));
        this.config = next;
        this._revision++;
        const ids = new Set();
        for (const decl of next) {
            ids.add(decl.id);
            const fiber = this._children.get(decl.id);
            if (!fiber) {
                this._children.set(decl.id, this._create(decl));
            }
            else if (!deepEqual(prev.get(decl.id), decl, true)) {
                // a top-down update is not written back
                fiber.update(decl, true);
            }
        }
        for (const [id, fiber] of this._children) {
            if (ids.has(id))
                continue;
            this._children.delete(id);
            fiber.dispose();
            // a repeated `dispose()` returns nothing, while `settle()` waits for the unload in either case
            const task = fiber.await();
            const remove = () => this._dying.delete(task);
            this._dying.add(task);
            task.then(remove, remove);
        }
    }
    _create(decl) {
        const group = this;
        const id = decl.id;
        return this.ctx.registry.use(Spec, decl, {
            getStack: this.ctx.fiber.options.getStack,
            commit(next) {
                // a child that has been removed or replaced is not written back
                if (group._children.get(id) !== this)
                    return;
                group.config = group.config.map(item => item.id === id ? next : item);
                group._revision++;
                // the raw config of the group fiber, read again when it restarts,
                // keeps the form in which it was declared (see `SpecRuntime`)
                const fiber = group.ctx.fiber;
                fiber.config = isRawValue(fiber.config) ? { __rawValue: group.config } : group.config;
            },
        });
    }
    /**
     * Wait until the group has realized its current declarations and every child has settled.
     * Rejects with an `AggregateError` of the failures of the children.
     */
    async settle() {
        while (true) {
            const fiber = this.ctx.fiber;
            if (fiber.inertia) {
                await fiber.inertia;
                continue;
            }
            if (this._dying.size) {
                await Promise.allSettled(this._dying);
                continue;
            }
            const revision = this._revision;
            const children = [...this._children.values()];
            const results = await Promise.allSettled(children.map(async (fiber) => {
                // the spec fiber constructs the `Spec` when it loads
                await fiber;
                await fiber.ctx[Spec.key].settle();
            }));
            // the group changed while waiting
            if (fiber.inertia || this._revision !== revision)
                continue;
            const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
            if (errors.length)
                throw new AggregateError(errors, `${errors.length} of ${children.length} specs failed`);
            return;
        }
    }
}
export default Group;
