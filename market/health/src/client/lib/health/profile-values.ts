/* pol: the values a profile may hold, shared by the profile page, seca self-service and LAN sync (which checks a
   peer's profile the same way the desktop app does: lan-sync §8). */

export const ETHNICITIES = ["Asian", "Caucasian", "AfroAmerican", "Hispanic", "Japanese", "Other"] as const;
export type Ethnicity = (typeof ETHNICITIES)[number];
/** A birth month, YYYY-MM, 1900-2099 */
export const BIRTH = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;
