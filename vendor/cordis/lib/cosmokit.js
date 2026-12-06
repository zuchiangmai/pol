// The parts of cosmokit 1.8.1 that Cordis uses, taken from its published
// lib/index.mjs and lib/index.d.ts unchanged except for TypeScript types.
// cosmokit is MIT, Copyright (c) 2021-present Shigma; see LICENSE.cosmokit.
// pol patch (Inline minimal dependencies, README.md): Cordis imports these locally instead of installing cosmokit.
export function isNullable(value) {
    return value === null || value === void 0;
}
export function defineProperty(object, key, value) {
    return Object.defineProperty(object, key, { writable: true, value, enumerable: false });
}
function tokenize(source, delimiters, delimiter) {
    const output = [];
    let state = 0; /* DELIM */
    for (let i = 0; i < source.length; i++) {
        const code = source.charCodeAt(i);
        if (code >= 65 && code <= 90) {
            if (state === 1 /* UPPER */) {
                const next = source.charCodeAt(i + 1);
                if (next >= 97 && next <= 122) {
                    output.push(delimiter);
                }
                output.push(code + 32);
            }
            else {
                if (state !== 0 /* DELIM */) {
                    output.push(delimiter);
                }
                output.push(code + 32);
            }
            state = 1; /* UPPER */
        }
        else if (code >= 97 && code <= 122) {
            output.push(code);
            state = 2; /* LOWER */
        }
        else if (delimiters.includes(code)) {
            if (state !== 0 /* DELIM */) {
                output.push(delimiter);
            }
            state = 0; /* DELIM */
        }
        else {
            output.push(code);
        }
    }
    return String.fromCharCode(...output);
}
export function hyphenate(source) {
    return tokenize(source, [45, 95], 45);
}
