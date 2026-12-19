import { diff } from "./diff.ts";
import { diffSum } from "./diff-sum.ts";
import { zuDid } from "./handles.ts";
import { live } from "./live.ts";
import { pack } from "./pack.ts";
import { rasl } from "./rasl.ts";
import { recs } from "./recs.ts";
import { relay, zuLogin } from "./relay.ts";
import type { Endpoint } from "./respond.ts";
import { svcCall, svcList } from "./svc.ts";
import { upload } from "./upload.ts";

export const endpoints: Endpoint[] = [recs, diff, diffSum, pack, upload, rasl, live, zuDid, svcList, svcCall, relay, zuLogin];
