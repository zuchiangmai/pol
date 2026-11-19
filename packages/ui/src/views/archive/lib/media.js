/* Carried from V0.2 (sibian-os src/lib/media.js) for 档案馆's view: the limits a file is checked against.
   Keeping bytes is the app's logic's (market/archive/src/files.ts); a view shows a file by its CID (os.file). */

export const ATTACH_TYPES = ["application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation"];
export const ATTACH_MAX = 50 * 1024 * 1024;
