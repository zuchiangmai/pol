var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { composeError } from 'cordis';
import { isNonNullable } from '../cosmokit.js';
import { builtin } from '../builtin.js';
import { Entry } from './entry.js';
import { EntryGroup } from './group.js';
import { EntryValidationError, validateOptions } from './utils.js';
// A Windows drive-letter path, e.g. `C:\app\component.js` or `C:/app/component.js`.
const driveLetter = /^[A-Za-z]:[\\/]/;
// Node names the modules only in the message:
// `Cannot find (module|package) '<target>' imported from <parent>`
function parseNotFound(error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND' || typeof error.message !== 'string')
        return;
    // later lines are hints, e.g. `Did you mean to import ...?`
    const [first, ...hints] = error.message.split('\n');
    const match = first.match(/^(Cannot find (?:module|package) '.*') imported from (.*)$/);
    if (match)
        return { description: match[1], parent: match[2], hints };
}
function toPath(url) {
    try {
        // pol change V3: node:url at run time.
        const nodeUrl = builtin('node:url');
        return url.startsWith('file:') && nodeUrl ? nodeUrl.fileURLToPath(url) : url;
    }
    catch {
        return url;
    }
}
function members(entry) {
    const { tree } = entry.parent;
    const result = [entry];
    const group = entry.subgroup;
    if (group?.tree !== tree)
        return result;
    for (const options of group.data) {
        const member = tree.store[options.id];
        if (member?.parent === group)
            result.push(...members(member));
    }
    return result;
}
export class ModuleNotFoundError extends Error {
    specifier;
    name = 'ModuleNotFoundError';
    code = 'ERR_MODULE_NOT_FOUND';
    constructor(specifier, message) {
        super(message);
        this.specifier = specifier;
    }
}
export class EntryTree {
    static sep = ':';
    ctx;
    enableLogs;
    root;
    store = Object.create(null);
    constructor(ctx) {
        this.ctx = ctx.extend({ baseUrl: ctx.baseUrl });
        this.root = new EntryGroup(this.ctx, this);
        const entry = this.ctx.fiber.entry;
        if (entry)
            entry.subtree = this;
    }
    get context() {
        return this.ctx;
    }
    *entries() {
        for (const entry of Object.values(this.store)) {
            yield entry;
            if (!entry.subtree)
                continue;
            yield* entry.subtree.entries();
        }
    }
    getTasks() {
        return [...this.entries()]
            .flatMap(entry => entry._initTask || [entry.outerFiber?.inertia, entry.innerFiber?.inertia])
            .filter(isNonNullable);
    }
    async await() {
        while (true) {
            const tasks = this.getTasks();
            if (!tasks.length)
                return;
            await Promise.allSettled(tasks);
        }
    }
    ensureId(options) {
        if (!options.id) {
            do {
                options.id = Math.random().toString(16).slice(2, 10);
            } while (this.store[options.id]);
        }
        return options.id;
    }
    resolve(id) {
        const parts = id.split(EntryTree.sep);
        let tree = this;
        const final = parts.pop();
        for (const part of parts) {
            tree = tree.store[part]?.subtree;
            if (!tree)
                throw new Error(`cannot resolve entry ${id}`);
        }
        const entry = tree.store[final];
        if (!entry)
            throw new Error(`cannot resolve entry ${id}`);
        return entry;
    }
    resolveGroup(id) {
        if (!id)
            return this.root;
        const entry = this.resolve(id);
        if (!entry.subgroup)
            throw new Error(`entry ${id} is not a group`);
        return entry.subgroup;
    }
    async create(options, parent = null, position = Infinity) {
        const group = this.resolveGroup(parent);
        const issues = validateOptions(options, EntryTree.sep, true);
        if (issues.length)
            throw new EntryValidationError(issues);
        const id = group.tree.ensureId(options);
        group.data.splice(position, 0, options);
        group.tree.commit({ id, group, options: options });
        return group.create(options);
    }
    remove(id) {
        const entry = this.resolve(id);
        const group = entry.parent;
        const legacy = entry.options;
        group.remove(legacy.id);
        group.tree.commit({ id: legacy.id, group, legacy });
    }
    async update(id, options, parent, position) {
        const entry = this.resolve(id);
        const source = entry.parent;
        const legacy = { ...entry.options };
        const issues = validateOptions(Entry.merge({ ...legacy }, options), EntryTree.sep, true);
        if (issues.length)
            throw new EntryValidationError(issues);
        if (parent !== undefined) {
            const target = this.resolveGroup(parent);
            const moved = target.tree === source.tree ? [] : members(entry);
            for (const member of moved) {
                const { id } = member.options;
                if (target.tree.store[id])
                    throw new Error(`entry ${id} already exists in the target tree`);
            }
            source.unlink(entry.options);
            target.data.splice(position ?? Infinity, 0, entry.options);
            entry.parent = target;
            // The target tree owns the moved entries from now on, so that it adopts
            // them instead of creating new ones when it reconciles its source.
            for (const member of moved) {
                delete source.tree.store[member.options.id];
                target.tree.store[member.options.id] = member;
                if (member.subgroup?.tree === source.tree)
                    member.subgroup.tree = target.tree;
            }
        }
        // `Entry.update` assigns the new options before its first `await`, so the
        // change is fully visible to `commit()` once the call returns.
        const task = entry.update(options, false, true);
        if (entry.parent.tree !== source.tree) {
            // a move across trees removes the entry from the source tree and
            // creates it in the target tree
            source.tree.commit({ id: legacy.id, group: source, legacy });
            entry.parent.tree.commit({ id: legacy.id, group: entry.parent, options: entry.options });
        }
        else {
            const from = entry.parent === source ? undefined : source;
            entry.parent.tree.commit({ id: legacy.id, group: entry.parent, from, options: entry.options, legacy });
        }
        return task;
    }
    import(name, getOuterStack) {
        // On Windows, a drive-letter path is converted with `pathToFileURL`.
        // pol change V3: no `process` or node:url in the browser.
        const nodeUrl = builtin('node:url');
        if (globalThis.process?.platform === 'win32' && nodeUrl && driveLetter.test(name)) {
            name = nodeUrl.pathToFileURL(name).href;
        }
        // to tell `name` apart from a module it imports
        let parent;
        // the helper resolves `name` only
        let unresolved;
        return composeError(async (info) => {
            // ModuleJob.run
            // onImport.tracePromise.__proto__
            // internal.import
            info.offset += 3;
            if (this.ctx.loader.internal) {
                parent = this.ctx.baseUrl;
                return await this.ctx.loader.internal.import(name, parent, {});
            }
            else if (name.startsWith('.')) {
                parent = import.meta.url;
                return await import(__rewriteRelativeImportExtension(/* @vite-ignore */ new URL(name, this.ctx.baseUrl).href));
            }
            else {
                // An `import()` written here anchors on this file, reaching the loader's
                // own dependencies. A helper inside the config file's project supplies
                // that project as the anchor; the plain import applies when no project
                // can be located.
                // pol change V3: resolve.ts imports Node modules; only this Node path loads it.
                const { createResolve } = await import('../resolve.js');
                const resolve = await createResolve(this.ctx.baseUrl);
                let url = name;
                if (resolve) {
                    try {
                        url = resolve(name);
                    }
                    catch (error) {
                        unresolved = error;
                        throw error;
                    }
                }
                parent = import.meta.url;
                return await import(__rewriteRelativeImportExtension(/* @vite-ignore */ url));
            }
        }, getOuterStack).catch((error) => {
            const notFound = parseNotFound(error);
            if (!notFound)
                throw error;
            if (error !== unresolved && (!parent || notFound.parent !== toPath(parent)))
                throw error;
            const result = new ModuleNotFoundError(name, [notFound.description, ...notFound.hints].join('\n'));
            const frames = getOuterStack?.() ?? [];
            // Node's frames are those of its resolver
            if (frames.length)
                result.stack = [`${result.name}: ${result.message}`, ...frames].join('\n');
            throw result;
        });
    }
    /**
     * Where a value of the entry options is written. A path that leaves the
     * source falls back to its deepest written ancestor.
     */
    getLocation(_id, _path) {
        return undefined;
    }
    locateExpr(_id, _path, _expr, _offset) {
        return undefined;
    }
}
