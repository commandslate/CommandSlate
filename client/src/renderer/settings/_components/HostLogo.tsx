// A Git host's mark, from the app's branding folder. GitHub's is drawn in the
// text colour so it reads on both themes; the rest keep their brand colour.
import { GitBranch } from "lucide-react";

import styles from "./GitHostsSection.module.scss";

const marks = import.meta.glob<string>(["../../../../../assets/branding/hosts/*.svg", "../../../../../assets/branding/trackers/github.svg"], {
  eager: true,
  query: "?url",
  import: "default",
});

const markFor = (id: string) => Object.entries(marks).find(([path]) => path.endsWith(`/${id}.svg`))?.[1];

export function HostLogo(props: { id: string; size?: number }) {
  const size = props.size ?? 16;
  const mark = markFor(props.id);
  if (!mark) return <GitBranch size={size} />;
  if (props.id === "github") {
    return <span className={styles.inkMark} style={{ width: size, height: size, maskImage: `url("${mark}")` }} aria-hidden />;
  }
  return <img src={mark} width={size} height={size} alt="" draggable={false} />;
}
