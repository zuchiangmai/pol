/* The part of V0.2's src/lib/solaauto.js that Social Layer's views use. Which grant of the automatic intake counts
   (grants, autoAt) is read from records, and is the app's side in pol (market/sola, api.autos). */

/* 那边的一场该不该自动收入（不看收没收过）：那边没取消、按它自己的时区落在起始日期或以后（day 是那一天，YYYY-MM-DD），
   不收每周重复的时候不是一个系列里的。服务器（server/solaauto.py 的 wanted）同一条 */
/** @param {{ cancelled?: boolean, series?: string }} x @param {{ since: string, weekly: boolean }} auto @param {string} day */
export const wanted = (x, auto, day) => !x.cancelled && day >= auto.since && (auto.weekly || !x.series);
