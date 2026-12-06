export interface JsExpr {
    __jsExpr: string;
}
export interface RawValue<T = any> {
    __rawValue: T;
}
export declare function isJsExpr(_value: any): _value is JsExpr;
export declare function isRawValue(value: any): value is RawValue;
export declare function evaluate(_ctx: object, _expr: string): never;
export declare function interpolate(_ctx: object, value: any, _path?: PropertyKey[]): any;
export declare function swap<T extends {}>(target: T, source?: T | null): void;
