// This package's version, as its package.json says: what its service reports in `about`.

import pkg from "../package.json" with { type: "json" };

export const VERSION: string = pkg.version;
