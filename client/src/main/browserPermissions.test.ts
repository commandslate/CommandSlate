import assert from "node:assert/strict";
import { test } from "node:test";

import { browserPermits } from "./browserPermissions.ts";

test("a site in the Browser gets no camera, location or app launch; a page on this computer does", () => {
  for (const permission of ["media", "geolocation", "notifications", "clipboard-read", "display-capture", "openExternal", "unknown"]) {
    for (const url of ["https://example.com/", "https://localhost.example.com/", "https://127.0.0.1.example.com/", "http://localhost@example.com/", "", "null"]) {
      assert.equal(browserPermits(permission, url), false, `${permission} for ${url}`);
    }
    for (const url of ["http://localhost:5173/a", "http://app.localhost:3000", "http://127.0.0.1:8080", "http://[::1]:3000/"]) {
      assert.equal(browserPermits(permission, url), true, `${permission} for ${url}`);
    }
  }
  assert.equal(browserPermits("fullscreen", "https://example.com/"), true);
});
