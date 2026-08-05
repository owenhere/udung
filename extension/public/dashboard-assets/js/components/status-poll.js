/** Poll an API path while the view is mounted; stops on dispose. */
export function createStatusPoll(fetchFn, onData, intervalMs = 1000) {
  let timer = null;
  let disposed = false;

  async function tick() {
    if (disposed) return;
    try {
      const data = await fetchFn();
      if (disposed) return;
      onData(data);
      if (disposed) return;
      const running = Boolean(data?.run?.running);
      timer = setTimeout(tick, running ? intervalMs : intervalMs * 2);
    } catch {
      if (disposed) return;
      timer = setTimeout(tick, intervalMs * 2);
    }
  }

  tick();

  return {
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    refresh() {
      if (disposed) return;
      if (timer) clearTimeout(timer);
      tick();
    },
  };
}
