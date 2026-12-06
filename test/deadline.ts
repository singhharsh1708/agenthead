import { vi } from "vitest";

/** Hold only the deadline under test; process I/O and polling use real timers. */
export function holdDeadline(delay: number) {
  const schedule = globalThis.setTimeout;
  const pending = new Map<ReturnType<typeof setTimeout>, () => void>();
  const spy = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation((callback, ms, ...args) => {
      if (ms !== delay) return schedule(callback, ms, ...args);
      const timer = schedule(callback, 60_000, ...args);
      pending.set(timer, () => {
        clearTimeout(timer);
        callback(...args);
      });
      return timer;
    });
  return {
    fire() {
      const next = pending.entries().next().value;
      if (!next) throw new Error("No pending deadline");
      pending.delete(next[0]);
      next[1]();
    },
    restore() {
      spy.mockRestore();
      for (const fire of pending.values()) fire();
      pending.clear();
    },
  };
}
