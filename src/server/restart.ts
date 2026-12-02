/**
 * Restarting the server within the process (after a restore was unpacked, #1076): the entry point
 * registers how; without it (tests, tools that build the app) the caller asks for a restart.
 */
let handler: (() => Promise<void>) | null = null;

export function onRestartRequest(fn: (() => Promise<void>) | null): void {
  handler = fn;
}

/** Restart shortly (after the answer is sent); false when this process cannot restart itself. */
export function requestRestart(): boolean {
  const fn = handler;
  if (!fn) return false;
  setTimeout(() => void fn(), 500).unref();
  return true;
}
