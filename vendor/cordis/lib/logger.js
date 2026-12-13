import { defineProperty, hyphenate } from './cosmokit.js';
import { Service } from './service.js';
import { createCallable, isObject, joinPrototype, symbols } from './utils.js';
/** Numeric severity thresholds for log filtering. */
export var LoggerLevel;
(function (LoggerLevel) {
    LoggerLevel[LoggerLevel["ERROR"] = 0] = "ERROR";
    LoggerLevel[LoggerLevel["WARN"] = 1] = "WARN";
    LoggerLevel[LoggerLevel["INFO"] = 2] = "INFO";
    LoggerLevel[LoggerLevel["DEBUG"] = 3] = "DEBUG";
})(LoggerLevel || (LoggerLevel = {}));
// Serialize circular references and bigints, which `JSON.stringify()` rejects.
function stringify(value) {
    const ancestors = [];
    return JSON.stringify(value, function (key, value) {
        if (typeof value === 'bigint')
            return `${value}n`;
        if (typeof value !== 'object' || value === null)
            return value;
        // `this` is the object that holds `value`, so the ancestors after it are no longer on the path.
        while (ancestors.length && ancestors.at(-1) !== this)
            ancestors.pop();
        if (ancestors.includes(value))
            return '[Circular]';
        ancestors.push(value);
        return value;
    });
}
// Format a value without throwing. A failed formatter falls back to `String(value)` only if
// `reveal` is set, since a formatter provided by an exporter may exist to hide the value.
function safeFormat(value, format, reveal) {
    try {
        return String(format());
    }
    catch { }
    if (reveal) {
        try {
            return String(value);
        }
        catch { }
    }
    return '[unformattable]';
}
/** Built-in printf-style placeholder formatters used by `Logger.format()`. */
const defaultFormatters = {
    s: (value) => String(value),
    d: (value) => Math.trunc(Number(value)),
    i: (value) => Math.trunc(Number(value)),
    f: (value) => Number(value),
    o: (value) => stringify(value),
    O: (value) => stringify(value),
    c: () => '',
    C: (value, exporter, message) => {
        return Logger.color(exporter, Logger.code(message.name, exporter.colors), value);
    },
};
function* expandError(value, visited = new Set()) {
    try {
        if (!(value instanceof Error)) {
            yield value;
            return;
        }
        // each error is logged once, which also terminates a cyclic chain
        if (visited.has(value))
            return;
        visited.add(value);
        const { cause } = value;
        if (cause) {
            yield* expandError(cause, visited);
            yield value;
            return;
        }
        for (let proto = Object.getPrototypeOf(value); proto; proto = Object.getPrototypeOf(proto)) {
            const name = Object.getOwnPropertyDescriptor(proto, 'name')?.value;
            if (name === 'AggregateError') {
                const members = value['errors'];
                if (Array.isArray(members) && members.length) {
                    for (const error of members) {
                        yield* expandError(error, visited);
                    }
                    return;
                }
                break;
            }
            else if (name === 'SuppressedError') {
                if ('error' in value && 'suppressed' in value) {
                    const { suppressed, error } = value;
                    yield* expandError(suppressed, visited);
                    yield* expandError(error, visited);
                    return;
                }
                break;
            }
        }
    }
    catch { }
    yield value;
}
/** Named logging facade exposing `error`, `warn`, `info` and `debug` methods. */
export class Logger {
    service;
    /**
     * Wrap `value` in ANSI color escape sequences according to `exporter.colors`, or stringify it when color output is disabled.
     * @experimental
     */
    static color(exporter, code, value, decoration = '') {
        if (!exporter.colors)
            return '' + value;
        return `\u001b[3${code < 8 ? code : '8;5;' + code}${exporter.colors >= 2 ? decoration : ''}m${value}\u001b[0m`;
    }
    /**
     * Compute a deterministic ANSI palette index for `name` based on color depth `level`.
     * @experimental
     */
    static code(name, level) {
        let hash = 0;
        for (let i = 0; i < name.length; i++) {
            hash = ((hash << 3) - hash) + name.charCodeAt(i) + 13;
            hash |= 0;
        }
        const colors = !level ? [] : level >= 2 ? c256 : c16;
        return colors[Math.abs(hash) % colors.length];
    }
    /**
     * Format `message` into text using `exporter.formatters` (falling back to
     * built-in formatters) and truncating each line to `exporter.maxLength`
     * (default `10240`).
     * @experimental
     */
    static format(exporter, message) {
        const args = message.args.slice();
        if (args[0] instanceof Error) {
            args[0] = args[0].stack || args[0].message;
            args.unshift('%s');
        }
        else if (typeof args[0] !== 'string') {
            args.unshift('%o');
        }
        let format = args.shift();
        format = format.replace(/%([a-zA-Z%])/g, (match, char) => {
            if (match === '%%')
                return '%';
            const custom = exporter.formatters?.[char];
            const formatter = custom ?? defaultFormatters[char];
            if (typeof formatter === 'function') {
                const value = args.shift();
                return safeFormat(value, () => formatter(value, exporter, message), !custom);
            }
            return match;
        });
        const customO = exporter.formatters?.o;
        const oFormatter = customO ?? defaultFormatters.o;
        for (const arg of args) {
            if (typeof arg === 'object' && arg) {
                format += ' ' + safeFormat(arg, () => oFormatter(arg, exporter, message), !customO);
            }
            else {
                format += ' ' + safeFormat(arg, () => arg, true);
            }
        }
        const { maxLength = 10240 } = exporter;
        return format.split(/\r?\n/g).map(line => {
            return line.slice(0, maxLength) + (line.length > maxLength ? '...' : '');
        }).join('\n');
    }
    constructor(options, service) {
        this.service = service;
        Object.assign(this, options);
        this.error = this._method('error', LoggerLevel.ERROR);
        this.info = this._method('info', LoggerLevel.INFO);
        this.warn = this._method('warn', LoggerLevel.WARN);
        this.debug = this._method('debug', LoggerLevel.DEBUG);
    }
    _method(type, level) {
        return (...args) => {
            // `expandError()` decides whether a single object is an error, since the check itself may throw
            if (args.length === 1 && isObject(args[0])) {
                for (const value of expandError(args[0])) {
                    this._dispatch(type, level, [value], false);
                }
            }
            else {
                this._dispatch(type, level, args, false);
            }
        };
    }
    // Deliver a message to every exporter. A failure of one exporter does not affect the others,
    // and is reported after the message has been delivered to all exporters. A failed report is dropped.
    _dispatch(type, level, args, report) {
        const service = this.service;
        const states = service['_states'];
        const sn = ++service['_snMessage'];
        const ts = Date.now();
        const getState = (exporter) => {
            let state = states.get(exporter);
            if (!state)
                states.set(exporter, state = { success: 0 });
            return state;
        };
        const resolve = (exporter) => {
            if (report)
                return;
            const state = getState(exporter);
            state.success = Math.max(state.success, sn);
        };
        // Consecutive failures of an exporter are reported once: a later failure is reported only if the exporter
        // has delivered an ordinary message since the reported one. Messages are ordered by `sn`, not by when an
        // asynchronous export settles, and a failure that settles late is merged into the reported one.
        const reject = (exporter) => {
            if (report)
                return false;
            const state = getState(exporter);
            const { success, reported } = state;
            if (reported !== undefined && !(reported < success && success < sn))
                return false;
            state.reported = sn;
            return true;
        };
        const errors = [];
        for (const exporter of service['exporters'].values()) {
            try {
                const targetLevel = exporter.levels?.[this.name] ?? exporter.levels?.default ?? this.level ?? LoggerLevel.INFO;
                if (targetLevel < level)
                    continue;
                const message = { sn, ts, type, level, name: this.name, ...this.meta, args };
                const result = exporter.export(message);
                // a non-thenable object also settles asynchronously, which is harmless since messages are ordered by `sn`
                if (isObject(result)) {
                    Promise.resolve(result).then(() => resolve(exporter), (error) => {
                        if (reject(exporter))
                            this._report(error);
                    });
                }
                else {
                    resolve(exporter);
                }
            }
            catch (error) {
                if (reject(exporter))
                    errors.push(error);
            }
        }
        for (const error of errors)
            this._report(error);
    }
    _report(error) {
        const logger = this.service('logger');
        for (const value of expandError(error)) {
            logger._dispatch('error', LoggerLevel.ERROR, [value], true);
        }
    }
}
/** ANSI 16-color palette indices used for logger name coloring. */
const c16 = [6, 2, 3, 4, 5, 1];
/** ANSI 256-color palette indices used for logger name coloring. */
const c256 = [
    20, 21, 26, 27, 32, 33, 38, 39, 40, 41, 42, 43, 44, 45, 56, 57, 62,
    63, 68, 69, 74, 75, 76, 77, 78, 79, 80, 81, 92, 93, 98, 99, 112, 113,
    129, 134, 135, 148, 149, 160, 161, 162, 163, 164, 165, 166, 167, 168,
    169, 170, 171, 172, 173, 178, 179, 184, 185, 196, 197, 198, 199, 200,
    201, 202, 203, 204, 205, 206, 207, 208, 209, 214, 215, 220, 221,
];
/**
 * Built-in logging service installed as `ctx.logger`.
 *
 * Callable to create a named `Logger`, and exposes `error`, `warn`, `info` and
 * `debug` directly using the caller fiber's derived name.
 */
export class LoggerService {
    bufferSize = 1000;
    buffer = [];
    ctx;
    _snMessage = 0;
    _snExporter = 0;
    // for each exporter, the serial numbers of the latest ordinary message it delivered and of the latest failure reported
    _states = new WeakMap();
    exporters = new Map();
    constructor(ctx) {
        const tracker = {
            property: 'ctx',
            noShadow: true,
        };
        const self = createCallable('logger', joinPrototype(Object.getPrototypeOf(this), Function.prototype), tracker);
        Object.assign(self, this);
        self.ctx = ctx;
        defineProperty(self, symbols.tracker, tracker);
        self.exporter({
            colors: 3,
            export: (message) => {
                self.buffer.push(message);
                // for better performance
                const overflow = self.buffer.length - self.bufferSize;
                if (overflow === 1) {
                    self.buffer.shift();
                }
                else if (overflow > 1) {
                    self.buffer.splice(0, overflow);
                }
            },
        });
        return self;
    }
    /**
     * Register a log exporter that is removed on unload.
     * @returns a disposer that removes the exporter.
     */
    exporter(exporter) {
        return this.ctx.effect(() => {
            const id = ++this._snExporter;
            this.exporters.set(id, exporter);
            return () => this.exporters.delete(id);
        }, 'ctx.logger.exporter()');
    }
    [symbols.invoke](name) {
        const caller = this[symbols.caller];
        const config = Service.prototype[Service.resolveIntercept].call(this);
        const fiber = (caller ?? this.ctx).fiber;
        name ??= config.name;
        name ??= hyphenate(fiber.name);
        return new Logger({
            name,
            level: config.level,
            meta: { fiber: new WeakRef(fiber) },
        }, this);
    }
    static {
        for (const type of ['error', 'info', 'warn', 'debug']) {
            ;
            LoggerService.prototype[type] = function (...args) {
                return this()[type](...args);
            };
        }
    }
}
