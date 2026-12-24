/** As many redirects as a browser follows. */
const MAX_REDIRECTS = 20;

/**
 * Fetches [url], following redirects as `fetch` does, with every address held
 * to [permit], which throws: a permitted host cannot send the request on to
 * one that is not.
 */
export async function fetchPermitted(url: URL, init: RequestInit, permit: (to: URL) => void): Promise<Response> {
  const headers = new Headers(init.headers);
  let { method = "GET", body } = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    permit(url);
    const res = await fetch(url, { ...init, method, headers, body, redirect: "manual" });
    const location = res.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
    await res.body?.cancel();
    const next = new URL(location, url);
    if (res.status === 303 ? method !== "HEAD" : res.status < 303 && method === "POST") {
      method = "GET";
      body = undefined;
      for (const name of ["content-type", "content-length", "content-encoding", "content-language", "content-location"]) headers.delete(name);
    }
    if (next.origin !== url.origin) for (const name of ["authorization", "cookie", "proxy-authorization"]) headers.delete(name);
    url = next;
  }
  throw new Error("too many redirects");
}
