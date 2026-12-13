import { Context } from './context.ts';
import { Fiber } from './fiber.ts';
import { symbols } from './utils.ts';
export type LoggerType = 'error' | 'info' | 'warn' | 'debug';
export type LoggerMethod = (format: any, ...param: any[]) => void;
export type Formatter = (value: any, exporter: Exporter, message: Message) => any;
/** Numeric severity thresholds for log filtering. */
export declare enum LoggerLevel {
    ERROR = 0,
    WARN = 1,
    INFO = 2,
    DEBUG = 3
}
export interface Message {
    /** Monotonically increasing sequence number assigned on dispatch. */
    sn: number;
    /** Dispatch timestamp in milliseconds since the Unix epoch. */
    ts: number;
    /** Logger name. */
    name: string;
    /** Severity method name (`'error'`, `'warn'`, `'info'` or `'debug'`). */
    type: LoggerType;
    /** Numeric severity level (`LoggerLevel`). */
    level: number;
    /** Raw arguments passed to the log call. */
    args: any[];
    /** Weak reference to the originating fiber, when created by `LoggerService`. */
    fiber?: WeakRef<Fiber>;
}
export interface Exporter {
    /** Color depth (`false` or `0` to disable, `1` for 16-color, `2` or higher for 256-color and decorations). */
    colors?: number | false;
    /** Maximum characters per formatted line before truncation (default `10240`). */
    maxLength?: number;
    /** Per-logger severity thresholds, with `default` as the fallback key. */
    levels?: Record<string, number>;
    /** Custom placeholder formatters overriding built-in formatters by specifier character. */
    formatters?: Record<string, Formatter>;
    /** Receive a structured log record. */
    export(message: Message): void;
}
export interface LoggerOptions {
    /** Display name included on each emitted message. */
    name: string;
    /** Extra fields merged into each emitted `Message`. */
    meta?: Partial<Message>;
    /** Default severity threshold when an exporter does not specify one. */
    level?: number;
}
export interface Logger extends LoggerOptions {
}
export interface Logger extends Record<LoggerType, LoggerMethod> {
}
/** Named logging facade exposing `error`, `warn`, `info` and `debug` methods. */
export declare class Logger {
    private service;
    /**
     * Wrap `value` in ANSI color escape sequences according to `exporter.colors`, or stringify it when color output is disabled.
     * @experimental
     */
    static color(exporter: Exporter, code: number, value: any, decoration?: string): string;
    /**
     * Compute a deterministic ANSI palette index for `name` based on color depth `level`.
     * @experimental
     */
    static code(name: string, level?: false | number): number;
    /**
     * Format `message` into text using `exporter.formatters` (falling back to
     * built-in formatters) and truncating each line to `exporter.maxLength`
     * (default `10240`).
     * @experimental
     */
    static format(exporter: Exporter, message: Message): string;
    constructor(options: LoggerOptions, service: LoggerService);
    private _method;
    private _dispatch;
    private _report;
}
export declare namespace LoggerService {
    interface Intercept {
        /** Default logger name overriding the hyphenated fiber name. */
        name?: string;
        /** Default severity threshold for loggers created under this intercept. */
        level?: number;
    }
}
export interface LoggerService extends Record<LoggerType, LoggerMethod> {
    /** Create a `Logger` with `name` (defaulting to the intercepted name or hyphenated fiber name). */
    (name?: string): Logger;
}
/**
 * Built-in logging service installed as `ctx.logger`.
 *
 * Callable to create a named `Logger`, and exposes `error`, `warn`, `info` and
 * `debug` directly using the caller fiber's derived name.
 */
export declare class LoggerService {
    [symbols.metadata]: LoggerService.Intercept;
    bufferSize: number;
    readonly buffer: Message[];
    private ctx;
    private _snMessage;
    private _snExporter;
    private _states;
    private exporters;
    constructor(ctx: Context);
    /**
     * Register a log exporter that is removed on unload.
     * @returns a disposer that removes the exporter.
     */
    exporter(exporter: Exporter): import("./fiber.ts").Disposable<Promise<void>>;
    [symbols.invoke](name?: string): Logger;
}
