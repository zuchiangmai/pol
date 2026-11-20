// What is left of 活动's old contract with its view: the one type 策展's view
// (views/curate.ts) still takes from it, written as 活动's model writes it
// (market/events/src/model.ts PictureRef). This file goes once 策展 is
// rewritten after DeepSeek Harness (P4) and takes the type from 活动's model.

/**
 * A picture to show: a file the city keeps, by its CID and media type, or an address on another platform (an event
 * taken in from Social Layer).
 */
export type PictureRef = { readonly cid: string; readonly type: string } | { readonly url: string };
