// What is typed in the address bar, as the URL the browser loads.

/** Hosts that are this machine or its network, which rarely serve https. */
const LOCAL = /^(localhost|127\.[\d.]+|0\.0\.0\.0|10\.[\d.]+|192\.168\.[\d.]+|\[::1\]|[^./:]+\.local)(:|\/|$)/i;

/**
 * "localhost:3000" is http, "example.com" is https, and an address that
 * already has a scheme is left alone. Only http and https load: null is
 * anything else, so a `file:` or `javascript:` address goes nowhere.
 */
export function toUrl(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${LOCAL.test(text) ? "http" : "https"}://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Whether [owner] is a thread's Browser, the one an agent's browser tools drive. */
export const isThreadOwner = (owner: string): boolean => owner.startsWith("thread:");
