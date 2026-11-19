/* 录制那边的一条规矩，活动的公开页要用（sibian-os src/lib/tape.js 的 mayRecord，原样）：
   谁能给这一场录音：主办、记录员，和这一场所属那座城的居民。 */
import { inCity, isHost } from "./ev.js";

export const mayRecord = (e, city, who, at) => !!e && !!who && (isHost(e, who, at) || e.crew.includes(who) || (inCity(e, city) && city.members.has(who)));
