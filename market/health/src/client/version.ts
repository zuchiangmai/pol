// pol: Health's version, as its package.json says: shown at the foot of 更多 so a report can say which one it was.

import pkg from "../../package.json" with { type: "json" };

export const VERSION: string = pkg.version;
