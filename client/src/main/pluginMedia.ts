// A user plugin's Image, Video and AudioPlayer load from the web
// (renderer/plugins/_components/Media.tsx). Those requests leave this app's
// own windows anonymous: no cookie, no credentials, no referrer, and any
// cookie the site answers with is dropped, so a link an agent put in a plugin
// learns nothing about the operator and stores nothing for later. The
// Browser's pages are in their own partition and keep their sign-ins.
import type { Session } from "electron";

/** The request kinds an `<img>`, `<video>` or `<audio>` makes. */
const MEDIA = new Set(["image", "media"]);

/** The headers that carry who is asking. */
const SENT = ["cookie", "authorization", "proxy-authorization", "referer"];

const fromWindow = (details: { webContentsId?: number; resourceType: string }) => details.webContentsId !== undefined && MEDIA.has(details.resourceType);

/** Keeps [session]'s web image and media requests from a window free of cookies and credentials. */
export function keepPluginMediaAnonymous(session: Session): void {
  const filter = { urls: ["http://*/*", "https://*/*"] };
  session.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    if (!fromWindow(details)) return callback({});
    const requestHeaders = Object.fromEntries(Object.entries(details.requestHeaders).filter(([name]) => !SENT.includes(name.toLowerCase())));
    callback({ requestHeaders });
  });
  session.webRequest.onHeadersReceived(filter, (details, callback) => {
    if (!fromWindow(details) || !details.responseHeaders) return callback({});
    const responseHeaders = Object.fromEntries(Object.entries(details.responseHeaders).filter(([name]) => name.toLowerCase() !== "set-cookie"));
    callback({ responseHeaders });
  });
}
