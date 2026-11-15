// Every endpoint the host answers under /.well-known/. A new endpoint is a
// module of its own, added to this list.

import { rasl } from "./rasl.ts";
import { recs } from "./recs.ts";
import type { Endpoint } from "./respond.ts";
import { upload } from "./upload.ts";

export const endpoints: Endpoint[] = [recs, upload, rasl];
