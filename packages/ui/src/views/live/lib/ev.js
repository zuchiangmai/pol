// The few parts of V0.2's src/lib/ev.js that the live view uses, as they were: where an event stands now and
// who hosts it. The event is the app's (LiveEvent in @pol/app-kit/views/live): pol's events have no host-pressed
// start, end or agenda yet, so state is only ever "cancelled", agenda and steps are empty, and the clock decides.
export const HOUR = 3600e3;
/* 进了城的日历：不属于哪座城的、只给有链接的人的不用过这一关 */
export const listed = (e) => e.review === "" || e.review === "ok";
export const endOf = (e) => (e.end ?? e.start + 3 * HOUR);
/* 这一场现在处在哪一步：主办的人按过的为准，没按过就看时间。
   按了开始、忘了按结束的，过了结束（或者按开始那一刻，取晚的）半天就算过去了，不再一直挂在当天、签到一直开着 */
export const LIVE_GRACE = 12 * HOUR;
export function phase(e, now = Date.now()) {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  /* 按过「下一环节」就算开始了；按过了最后一段就算结束了（主办按的「开始」「结束」在这之后的，以它为准） */
  const st = lastStep(e, now);
  if (st && st.at >= (e.stateAt || 0)) {
    if (st.i >= e.agenda.length) return "ended";
    return now > Math.max(endOf(e), st.at) + LIVE_GRACE ? "past" : "live";
  }
  if (e.state === "live" && now > Math.max(endOf(e), e.stateAt || 0) + LIVE_GRACE) return "past";
  if (e.state === "live") return e.state;
  if (now > endOf(e)) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}
export const over = (e, now = Date.now()) => ["ended", "past"].includes(phase(e, now)) || (e.state === "cancelled" && now > endOf(e));
/* 当天（moment 的 day）：进行中，或者开始前两小时到结束之间。按了开始、忘了按结束的一直算到结束后半天。签到不看它，什么时候都能签 */
export const checkInOpen = (e, now = Date.now()) => { const p = phase(e, now); return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR); };
/* 此刻：活动页按它排。会前（before）是去不去；当天（day，开始前两小时到结束）是到场、进现场；
   之后（after）是回看、收尾；取消了（cancelled）。主办按过「开始」就一直是当天，直到按「结束」 */
export function moment(e, now = Date.now()) {
  if (phase(e, now) === "cancelled") return "cancelled";
  if (over(e, now)) return "after";
  return checkInOpen(e, now) ? "day" : "before";
}
/* 某一刻的主办名单：不给 at 是现在 */
function hostsAt(e, at) {
  if (at === undefined || !e.hostLog?.length) return e.hosts || [];
  let cur = e.hostLog[0].hosts;
  for (const x of e.hostLog) { if (x.at > at) break; cur = x.hosts; }
  return cur;
}
export const isHost = (e, who, at) => !!who && (hostsAt(e, at).includes(who) || (!!e.curates && e.curates(who, at)));
export const moderates = (e, who) => isHost(e, who) || (!!who && e.mods.includes(who));
/* 到 now 为止最后一条「下一环节」（按时间排，同一刻按指纹） */
function lastStep(e, now) {
  let cur = null;
  for (const x of e.steps || []) if (x.at <= now && (!cur || x.at > cur.at)) cur = x;
  return cur;
}
