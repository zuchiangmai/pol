// A signed envelope as an app hands it to its view (@pol/app-kit/envelope makes and opens them): a record header the
// person's key signed and its body, each DRISL in base64url. Kept apart so a view reads the shape without the Zu code.
export interface Envelope {
  readonly format: "zu-record";
  /** The signed header, DRISL in base64url. */
  readonly record: string;
  /** The body the header names, DRISL in base64url. */
  readonly body: string;
}
