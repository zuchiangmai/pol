// Every endpoint the host answers under /.well-known/. A new endpoint is a
// module of its own, added to this list.

import { zuDid } from "./handles.ts";
import { live } from "./live.ts";
import { recs } from "./recs.ts";
import type { Endpoint } from "./respond.ts";
import { svcCall, svcList } from "./svc.ts";

export const endpoints: Endpoint[] = [recs, live, zuDid, svcList, svcCall];
