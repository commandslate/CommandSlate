// The deck catalog's FileDrop: a box a file is dropped on or clicked to
// choose one. Each file taken is copied into the workspace's dropped folder
// by the main process, and the plugin gets only `dropped/<name>` with what the
// file is: `{path, name, size, type, width, height}` written through its
// bound value (a list with `multiple`), then its action, as a Button's.
// Nothing is written or sent until every copy has been made.
import { createComponentImplementation } from "@a2ui/react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { dropPluginFile, useStore } from "../../store.ts";
import { FileDrop } from "../../ui/FileDrop.tsx";
import { FileDropApi, MAX_DROP_BYTES } from "../_lib/apis.ts";
import { droppedRef } from "../_lib/dropped.ts";
import { weightStyle } from "../_lib/weight.ts";

/** What a plugin is told about one file it was given. */
export type DroppedFile = { path: string; name: string; size: number; type: string; width: number | null; height: number | null };

/** A picture's own size in pixels, or null for a file that is not one the page can decode. */
async function pictureSize(file: File): Promise<{ width: number; height: number } | null> {
  if (!file.type.startsWith("image/")) return null;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

export const PluginFileDrop = createComponentImplementation(FileDropApi, ({ props, accessibilityRef }) => {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const maxSize = Math.min(props.maxSize ?? MAX_DROP_BYTES, MAX_DROP_BYTES);

  const take = async (files: File[]) => {
    if (!workspaceDir || busy) return;
    setBusy(true);
    setProblem(null);
    const dropped: DroppedFile[] = [];
    try {
      for (const file of files) {
        const name = await dropPluginFile(workspaceDir, file.name, new Uint8Array(await file.arrayBuffer())).catch(() => null);
        if (name === null) {
          setProblem(l10n.fileDrop.failed(file.name));
          continue;
        }
        const size = await pictureSize(file);
        dropped.push({
          path: droppedRef(name),
          // The copy's name, made safe by the main process: no colon, so nothing written here reads as a link.
          name,
          size: file.size,
          type: file.type || "application/octet-stream",
          width: size?.width ?? null,
          height: size?.height ?? null,
        });
      }
    } finally {
      setBusy(false);
    }
    if (dropped.length === 0) return;
    props.setValue(props.multiple ? dropped : dropped[0]);
    // After the write, so the action's bindings and the data model it sends hold the drop.
    void props.action?.();
  };

  return (
    <FileDrop
      ref={accessibilityRef}
      label={typeof props.label === "string" ? props.label : undefined}
      accept={props.accept}
      multiple={props.multiple}
      maxSize={maxSize}
      disabled={!workspaceDir}
      busy={busy}
      problem={problem}
      onFiles={(files) => void take(files)}
      style={weightStyle(props.weight)}
    />
  );
});
