export function onDraftReview(refresh: (entering: boolean) => Promise<unknown> | undefined) {
  let pending = false;
  const read = (entering: boolean) => {
    if (pending || document.visibilityState === "hidden") return;
    const task = refresh(entering);
    if (!task) return;
    pending = true;
    const done = () => {
      pending = false;
    };
    void task.then(done, done);
  };
  const wake = () => read(false);
  read(true);
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
  return () => {
    window.removeEventListener("focus", wake);
    document.removeEventListener("visibilitychange", wake);
  };
}
