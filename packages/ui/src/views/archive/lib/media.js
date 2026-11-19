/* Carried from V0.2 (sibian-os src/lib/media.js) for 档案馆's view: the limits a file is checked against.
   Keeping and fetching bytes is the app's logic's (market/archive/src/files.ts). */

export const ATTACH_TYPES = ["application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation"];
export const ATTACH_MAX = 50 * 1024 * 1024;
/* Where a file's bytes are downloaded from: the device's file service is not carried yet, so nowhere. */
export const mediaPath = () => "";
