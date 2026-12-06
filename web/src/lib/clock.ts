// The browser's one clock module. Business time always comes from the server's `now`;
// the browser clock only advances a countdown between two server answers.
export function browserNowMs(): number {
  return Date.now();
}

/** A Date from epoch milliseconds (no clock read). */
export function dateFromMs(ms: number): Date {
  return new Date(ms);
}
