// Whether macOS lets this app reach the local network. macOS has no API that
// reads the Local Network privacy switch, so this sends one empty datagram to
// a subnet's broadcast address: while access is off (or not yet answered),
// macOS fails the send with EHOSTUNREACH; with it on, the send goes out.
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";

import type { LocalNetworkAccess } from "../shared/bridge.ts";
import { broadcastAddresses, LAN_PORT } from "./nearbyPairing.ts";

export function localNetworkAccess(): Promise<LocalNetworkAccess> {
  // Only macOS gates the local network per app.
  if (process.platform !== "darwin") return Promise.resolve("notNeeded");
  // The limited broadcast is left out: some networks drop it, and an unplugged machine fails it either way.
  const target = broadcastAddresses(networkInterfaces()).find((a) => a !== "255.255.255.255");
  if (!target) return Promise.resolve("unknown");
  return new Promise((done) => {
    const socket = createSocket({ type: "udp4" });
    let settled = false;
    const finish = (answer: LocalNetworkAccess) => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        // Already closed by the error that ended it.
      }
      done(answer);
    };
    const verdict = (error: NodeJS.ErrnoException | null | undefined): LocalNetworkAccess =>
      !error ? "allowed" : error.code === "EHOSTUNREACH" ? "blocked" : "unknown";
    socket.once("error", (error) => finish(verdict(error)));
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        return finish("unknown");
      }
      socket.send(Buffer.alloc(0), LAN_PORT, target, (error) => finish(verdict(error)));
    });
    setTimeout(() => finish("unknown"), 2_000);
  });
}
