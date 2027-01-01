// A single alarm per loaded, idle session. Timers may be suspended while
// backgrounded, so check both clocks before accepting another review.
export function modelIdle(onExpired: () => void, clock = {
  wall: () => Date.now(),
  mono: () => performance.now(),
  schedule: (callback: () => void, ms: number) => window.setTimeout(callback, ms),
  cancel: (id: number) => window.clearTimeout(id)
}) {
  const stamp = () => ({ wall: clock.wall(), mono: clock.mono() });
  type Stamp = ReturnType<typeof stamp>;
  const elapsed = (start: Stamp) => Math.max(0, clock.wall() - start.wall, clock.mono() - start.mono);
  let idle: Stamp | undefined, background: Stamp | undefined, alarm: number | undefined;
  function stop() {
    if (alarm !== undefined) clock.cancel(alarm);
    alarm = idle = background = undefined;
  }
  function check(hidden: boolean) {
    if (!idle) return;
    if (alarm !== undefined) clock.cancel(alarm);
    if (hidden) background ??= stamp();
    // Check the previous hidden interval even on the first visible frame.
    const ms = Math.min(300_000 - elapsed(idle), background ? 60_000 - elapsed(background) : Infinity);
    if (ms <= 0) {
      stop();
      onExpired();
      return;
    }
    if (!hidden) background = undefined;
    const session = idle;
    alarm = clock.schedule(() => {
      if (idle === session) check(hidden);
    }, hidden ? ms : 300_000 - elapsed(idle));
  }
  function start(hidden: boolean) {
    stop();
    idle = stamp();
    check(hidden);
  }
  return { start, stop, check };
}
