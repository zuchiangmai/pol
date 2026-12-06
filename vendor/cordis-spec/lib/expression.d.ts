export interface JsExpr {
    __jsExpr: string;
}
export interface RawValue<T = any> {
    __rawValue: T;
}
export declare function isJsExpr(_value: any): _value is JsExpr;
export declare function isRawValue(value: any): value is RawValue;
/** 1-based, with columns in UTF-16 code units. */
export interface SourceLocation {
    filename: string;
    line: number;
    column: number;
}
/** Where an expression is written, and the frames of the declaration that contains it. */
export interface ExprTrace {
    label: string;
    locate: (offset: number) => SourceLocation | undefined;
    getStack: () => string[];
}
export declare function evaluate(_ctx: object, _expr: string, _trace?: ExprTrace): never;
/** Evaluate the expressions in a value, skipping `RawValue` nodes. */
export declare function interpolate(ctx: object, value: any, path: PropertyKey[], getLocation?: (path: PropertyKey[], offset?: number) => SourceLocation | undefined, getStack?: () => string[]): any;
export declare function swap<T extends {}>(target: T, source?: T | null): void;
export declare function formatLocation(location: SourceLocation): string;
export declare function formatIssue(message: string, location?: SourceLocation, path?: string): string;
export interface Issue {
    message: string;
    path: PropertyKey[];
}
export type Locate = (path: PropertyKey[]) => SourceLocation | undefined;
export declare function formatIssues(title: string, issues: readonly Issue[], locate?: Locate): string;
export declare function relocate(error: Error, message: string, frames: string[]): void;
