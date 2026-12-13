import { leaf } from "../../lib/paths.ts";
import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { fileKey, openFile } from "../../store.ts";
import { Note } from "../../ui/Text.tsx";
import { searchFiles } from "../_lib/files.ts";
import type { EntryAt } from "./EntryMenu.tsx";
import { TreeRow } from "./TreeRow.tsx";

/** The files across the thread's repos whose path holds what was typed, each with the folder it is in. */
export function FileHits(props: { repos: string[]; query: string; active: string | null; reads: number; onMenu: (entry: EntryAt) => void }) {
  const { repos, query } = props;
  const hits = useRead(`${repos.join(" ")} ${query} ${props.reads}`, async () => {
    const found = await Promise.all(repos.map(async (repo) => ({ repo, hits: await searchFiles(repo, query) })));
    return {
      files: found.flatMap(({ repo, hits }) => (hits?.paths ?? []).map((path) => ({ repo, path }))),
      truncated: found.some(({ hits }) => hits?.truncated),
    };
  });
  if (hits === undefined) return null;
  if (!hits || hits.files.length === 0) return <Note>{l10n.noFilesMatch}</Note>;
  return (
    <>
      {hits.files.map(({ repo, path }) => {
        const name = leaf(path);
        const folder = path.slice(0, -name.length - 1);
        // With several repos the folder is led by the repo it is in.
        const detail = repos.length > 1 ? fileKey(repo, folder) : folder;
        const key = fileKey(repo, path);
        return (
          <TreeRow
            key={key}
            name={name}
            depth={0}
            detail={detail || undefined}
            selected={props.active === key}
            data-path={key}
            onClick={() => openFile(repo, path)}
            onMenu={(at) => props.onMenu({ repo, path, dir: false, ...at })}
          />
        );
      })}
      {hits.truncated && <Note>{l10n.moreNotShown}</Note>}
    </>
  );
}
