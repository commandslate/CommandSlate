// A still of a look for a picker's tile: its colour, CSS and image as they
// lie, a video's first frame, and a page marked as one rather than run, so a
// grid of tiles starts no scripts.
import { AppWindow } from "lucide-react";

import type { Look } from "../lib/backdrops.ts";
import styles from "./LookPreview.module.scss";

export function LookPreview(props: { look: Look }) {
  const { look } = props;
  return (
    <span className={styles.preview} aria-hidden>
      {look.color && <span className={styles.fill} style={{ backgroundColor: look.color }} />}
      {look.css && <span className={styles.fill} style={{ background: look.css }} />}
      {look.image && (
        <span
          className={styles.fill}
          style={{ backgroundImage: `url(${JSON.stringify(look.image.src)})`, backgroundSize: look.image.fit === "tile" ? "auto" : "cover", backgroundPosition: look.image.position, opacity: look.image.opacity }}
        />
      )}
      {look.video && <video className={styles.fill} src={look.video.src} muted preload="metadata" style={{ objectFit: "cover", opacity: look.video.opacity }} />}
      {look.html && (
        <span className={styles.page}>
          <AppWindow size={16} />
        </span>
      )}
    </span>
  );
}
