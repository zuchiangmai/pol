const SEEN_KEY = "health:stations-seen";

export function wasSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function keepSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {}
}
