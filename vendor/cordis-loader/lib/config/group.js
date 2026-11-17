import { Service } from 'cordis';
import { isNullable } from '../cosmokit.js';
import { Entry } from './entry.js';
import { EntryTree } from './tree.js';
import { EntryValidationError, formatIssues, formatLocation, relocate, validateOptions } from './utils.js';
export class EntryGroup {
    ctx;
    tree;
    static key = Symbol.for('cordis.group');
    data = [];
    constructor(ctx, tree) {
        this.ctx = ctx;
        this.tree = tree;
        const entry = ctx.fiber.entry;
        if (entry)
            entry.subgroup = this;
    }
    get context() {
        return this.ctx;
    }
    async create(options) {
        const issues = validateOptions(options, EntryTree.sep);
        if (issues.length)
            throw this._reject(options, issues);
        const id = this.tree.ensureId(options);
        const entry = this.tree.store[id] ??= new Entry(this.ctx.loader);
        // Entry may be moved from another group,
        // so we need to update the parent reference.
        entry.parent = this;
        // Use `create: true` to replace existing entry.options.
        await entry.update(options, true, true);
        return entry.id;
    }
    getOuterStack(id) {
        const location = this.tree.getLocation(id, []);
        const frames = location ? [`    at ${id} (${formatLocation(location)})`] : [];
        return [...frames, ...this.ctx.fiber.entry?.getOuterStack() ?? []];
    }
    _reject(options, issues) {
        const error = new EntryValidationError(issues);
        const id = options?.id;
        if (isNullable(id))
            return error;
        // unregistered first, so the disposal is not taken for a self-dispose
        const entry = this.tree.store[id];
        if (entry) {
            delete this.tree.store[id];
            entry.dispose();
            this.context.emit('loader/partial-dispose', entry, entry.options, false);
        }
        const frames = this.getOuterStack(id);
        if (!frames.length)
            return error;
        const locate = (path) => this.tree.getLocation(id, path);
        relocate(error, formatIssues('invalid entry options', issues, locate), frames);
        return error;
    }
    unlink(options) {
        const config = this.data;
        const index = config.indexOf(options);
        if (index >= 0)
            config.splice(index, 1);
    }
    remove(id, isDispose = false) {
        const entry = this.tree.store[id];
        // an entry that another group already adopted (a file-driven move) belongs
        // to that group now
        if (!entry || entry.parent !== this)
            return;
        // Unregister before disposing: the loader's `internal/plugin` handler
        // distinguishes "removed by the loader" from "disposed itself" by checking
        // whether the entry is still in the store.
        delete this.tree.store[id];
        entry.dispose();
        if (!isDispose) {
            this.unlink(entry.options);
        }
        this.context.emit('loader/partial-dispose', entry, entry.options, false);
    }
    async update(config) {
        const oldConfig = this.data;
        this.data = config;
        const oldMap = Object.fromEntries(oldConfig.map(options => [options?.id, options]));
        // non-objects are rejected by `create`
        const newMap = Object.fromEntries(config.map(options => [options?.id ?? Symbol('anonymous'), options]));
        // update inner components
        const ids = Reflect.ownKeys({ ...oldMap, ...newMap });
        await Promise.all(ids.map(async (id) => {
            if (newMap[id]) {
                await this.create(newMap[id]).catch((error) => {
                    this.ctx.logger.error(error);
                });
            }
            else {
                this.remove(id);
            }
        }));
    }
    stop() {
        for (const options of this.data) {
            this.remove(options.id, true);
        }
    }
}
export class Group extends EntryGroup {
    ctx;
    config;
    static initial = [];
    static [EntryGroup.key] = true;
    constructor(ctx, config) {
        super(ctx, ctx.fiber.entry.parent.tree);
        this.ctx = ctx;
        this.config = config;
        ctx.on('internal/update', config => this.update(config));
    }
    async *[Service.init]() {
        yield () => this.stop();
        await this.update(this.config);
    }
}
