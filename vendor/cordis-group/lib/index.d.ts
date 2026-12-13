import { Context } from 'cordis';
import type { StandardSchemaV1 } from './standard-schema.ts';
import { RawValue, SpecConfig } from '@cordisjs/spec';
declare module 'cordis' {
    interface Context {
        /** @internal */
        [Group.key]?: Group;
    }
}
/**
 * Realizes a list of declarations, each by a child spec identified by its `id`,
 * under the spec host provided by the context.
 */
export declare class Group {
    ctx: Context;
    config: SpecConfig[];
    /** @internal */
    static readonly key: unique symbol;
    /** Standard Schema validator for a group's `SpecConfig[]` declarations. */
    static Config: StandardSchemaV1<SpecConfig[] | RawValue<SpecConfig[]>, SpecConfig[]>;
    /** The spec fiber of each child, by `id`. */
    private _children;
    /** The unloading of the spec fibers of the removed children. */
    private _dying;
    /** Incremented on every reconciliation and write-back. */
    private _revision;
    constructor(ctx: Context, config: SpecConfig[]);
    private _update;
    private _create;
    /**
     * Wait until the group has realized its current declarations and every child has settled.
     * Rejects with an `AggregateError` of the failures of the children.
     */
    settle(): Promise<void>;
}
export default Group;
