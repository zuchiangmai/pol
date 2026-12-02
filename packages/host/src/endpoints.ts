import { cells } from "./cells.ts";
import { diff } from "./diff.ts";
import { zuDid } from "./handles.ts";
import { live } from "./live.ts";
import { rasl } from "./rasl.ts";
import { recs } from "./recs.ts";
import { relay, zuLogin } from "./relay.ts";
import type { Endpoint } from "./respond.ts";
import { svcCall, svcList } from "./svc.ts";
import { upload } from "./upload.ts";

export const endpoints: Endpoint[] = [recs, cells, diff, upload, rasl, live, zuDid, svcList, svcCall, relay, zuLogin];
