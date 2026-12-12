import { useEffect, useState } from "react";

export const localToday = (now: number): string => {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function useToday(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const check = () => {
      const t = Date.now();
      setNow((prev) => (localToday(prev) === localToday(t) ? prev : t));
    };
    const id = setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);
  return now;
}
