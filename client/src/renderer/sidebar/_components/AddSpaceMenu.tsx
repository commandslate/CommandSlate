import { Plus } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { openNewSpace } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";

/** The space list's add: opens New space, its name and then its repos. */
export function AddSpaceMenu() {
  return (
    <IconButton title={l10n.spacesAdd} data-action="add-space" onClick={openNewSpace}>
      <Plus size={14} />
    </IconButton>
  );
}
