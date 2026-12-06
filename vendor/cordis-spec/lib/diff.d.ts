import type { Component } from 'cordis';
/**
 * Compare two raw configs, treating schema-declared volatile fields at fixed object paths as equal
 * and absent objects as their schema default, without validating config or modifying inputs.
 */
export declare function equalExceptVolatile(previous: unknown, next: unknown, schema: Component.Runtime['Config']): boolean;
