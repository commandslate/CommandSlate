// The page a plugin's browser sign-in lands on: the engine's own
// (`rust/engine/src/oauth_result_page.html`), so a plugin's sign-in looks like
// the app's. Self-contained so it draws offline; every word put in is escaped.

/** What one outcome's page says. */
export type SignInPageWords = { title: string; eyebrow: string; heading: string; body: string };

const safe = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function signInPage(ok: boolean, words: SignInPageWords): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>CommandSlate - ${safe(words.title)}</title>
<style>
  :root {
    color-scheme: dark;
    --cs-bg: #0c0d0e;
    --cs-surface: #151719;
    --cs-border: rgba(255, 255, 255, 0.07);
    --cs-border-strong: rgba(255, 255, 255, 0.13);
    --cs-text-primary: #eceef0;
    --cs-text-secondary: #b4babf;
    --cs-text-tertiary: #8a9096;
    --cs-logo-edge: #b9c2cb;
    --cs-cursor: #ffb877;
    --cs-ok: #4fa574;
    --cs-err: #e05a4f;
    --cs-radius: 8px;
    --cs-font-mono: 'JetBrains Mono', ui-monospace, 'Cascadia Code', 'Cascadia Mono', Consolas, Menlo, monospace;
    --cs-font-sans: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  }
  .ok { --cs-state: var(--cs-ok); }
  .err { --cs-state: var(--cs-err); }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; align-items: center; justify-content: center;
    padding: 24px; box-sizing: border-box;
    background: var(--cs-bg); color: var(--cs-text-primary);
    font-family: var(--cs-font-sans); font-size: 16px; line-height: 1.6;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: 100%; max-width: 30rem; box-sizing: border-box;
    padding: 2.5rem 2.25rem; text-align: center;
    background: var(--cs-surface);
    border: 1px solid var(--cs-border-strong);
    border-top: 2px solid var(--cs-state);
    border-radius: var(--cs-radius);
  }
  .mark { display: block; width: 44px; height: 44px; margin: 0 auto 1.5rem; overflow: visible; }
  .mark .slate { fill: var(--cs-bg); stroke: var(--cs-logo-edge); }
  .mark .chevron { stroke: var(--cs-text-primary); }
  .mark .cursor { fill: var(--cs-cursor); filter: drop-shadow(0 0 1.5px rgba(255, 184, 119, 0.7)); }
  .mark .state { fill: var(--cs-state); stroke: var(--cs-surface); }
  .eyebrow {
    display: inline-flex; align-items: center; gap: 0.5rem; margin: 0;
    font-family: var(--cs-font-mono); font-size: 0.7rem; font-weight: 600;
    letter-spacing: 0.14em; text-transform: uppercase;
    color: var(--cs-text-tertiary);
  }
  .eyebrow .state { color: var(--cs-state); }
  h1 {
    margin: 1rem 0 0;
    font-family: var(--cs-font-mono); font-size: clamp(1.35rem, 4.5vw, 1.75rem);
    font-weight: 600; letter-spacing: -0.02em; line-height: 1.2;
  }
  p.blurb { margin: 1rem auto 0; max-width: 40ch; font-size: 0.95rem; color: var(--cs-text-secondary); }
</style>
</head>
<body>
  <main class="card ${ok ? "ok" : "err"}">
    <svg class="mark" viewBox="0 0 32 32" role="img" aria-label="CommandSlate">
      <rect class="slate" x="4" y="4" width="24" height="24" rx="1.5" stroke-width="2"></rect>
      <path class="chevron" d="M10 11 L15.5 16 L10 21" fill="none" stroke-width="3" stroke-linecap="square" stroke-linejoin="miter"></path>
      <rect class="cursor" x="16.5" y="19" width="6.5" height="3"></rect>
      <circle class="state" cx="28" cy="4" r="4" stroke-width="2"></circle>
    </svg>
    <p class="eyebrow">CommandSlate <span aria-hidden="true">·</span> <span class="state">${safe(words.eyebrow)}</span></p>
    <h1>${safe(words.heading)}</h1>
    <p class="blurb">${safe(words.body)}</p>
  </main>
</body>
</html>`;
}

const DEFAULT_DONE: SignInPageWords = { title: "Signed in", eyebrow: "Signed in", heading: "You're signed in", body: "You can return to CommandSlate — this tab can be closed." };
const DEFAULT_FAILED: SignInPageWords = { title: "Sign-in problem", eyebrow: "Not signed in", heading: "Couldn’t sign in", body: "Return to CommandSlate and try again." };

/** A plugin's words for a page, each field a short string, else the defaults. */
export function pageWords(asked: unknown, ok: boolean): SignInPageWords {
  const fallback = ok ? DEFAULT_DONE : DEFAULT_FAILED;
  if (!asked || typeof asked !== "object") return fallback;
  const pick = (key: keyof SignInPageWords) => {
    const v = (asked as Record<string, unknown>)[key];
    return typeof v === "string" && v.length <= 200 ? v : fallback[key];
  };
  return { title: pick("title"), eyebrow: pick("eyebrow"), heading: pick("heading"), body: pick("body") };
}
