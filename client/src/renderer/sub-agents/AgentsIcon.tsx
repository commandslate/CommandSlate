import type { LucideIcon, LucideProps } from "lucide-react";
import { forwardRef } from "react";

import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { openProvider, useStore } from "../store.ts";

/** The Agents tab's icon: the mark of the provider the open thread is on. */
export const AgentsIcon: LucideIcon = forwardRef<SVGSVGElement, LucideProps>(function AgentsIcon(props, _ref) {
  const provider = useStore(openProvider);
  return <ProviderLogo id={provider ?? "claude"} size={Number(props.size ?? 14)} />;
});
