// Every endpoint the host answers under /.well-known/. A new endpoint is a
// module of its own, added to this list.

import { diff } from "./diff.ts";
import { zuDid } from "./handles.ts";
import { live } from "./live.ts";
import { rasl } from "./rasl.ts";
import { recs } from "./recs.ts";
import { relay, zuLogin } from "./relay.ts";
import type { Endpoint } from "./respond.ts";
import { svcCall, svcList } from "./svc.ts";
import { upload } from "./upload.ts";

export const endpoints: Endpoint[] = [recs, diff, upload, rasl, live, zuDid, svcList, svcCall, relay, zuLogin];
