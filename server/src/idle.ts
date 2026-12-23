export interface Idle {
  /** Someone did something: start the time again. */
  used(): void;
  secondsLeft(): number;
}

/** Calls `off` once `minutes` have passed without a use. Starting counts as one. */
export function offWhenUnused(minutes: number, off: () => void): Idle {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let end = 0;
  function used() {
    clearTimeout(timer);
    timer = setTimeout(off, minutes * 60_000);
    end = Date.now() + minutes * 60_000;
  }
  used();
  return { used, secondsLeft: () => Math.max(0, Math.ceil((end - Date.now()) / 1000)) };
}
