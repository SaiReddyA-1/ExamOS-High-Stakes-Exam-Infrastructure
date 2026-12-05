import { clock } from "@ph/platform";

/** Business time (the injectable clock) plus a number of milliseconds. */
export function businessTimePlus(ms: number): Date {
  const when = clock.now();
  when.setTime(when.getTime() + ms);
  return when;
}
