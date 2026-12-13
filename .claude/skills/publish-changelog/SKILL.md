---
name: publish-changelog
description: Write a release's changelog entry onto the CommandSlate website (commandslate.ai/changelog). Use when the user wants to add a changelog entry, publish the changelog, update the website changelog, write release notes for the site, or backfill the site's changelog after a release.
---

# Publish the website changelog

**This skill ends in a write to a LIVE production database.** The website has
no changelog files: https://commandslate.ai/changelog/ is served from the
`releaseNote` table of the auth service's D1 database, and an entry goes live
the moment its row exists. Everything before the final `--write` is safe and
repeatable. The write itself is backed up first, shown in full, and typed-
confirmed by the operator. **The agent never runs `--write`.** It drafts,
checks, dry-runs, commits, and hands the operator the command.

Run it right after a stable release (`release-a-react-version`): the
release's tag notes are the source for the website entry.

## What an entry is

One row per release, and on the website one entry per **minor** version
(`v0.26.0`), with that line's patch releases folded in. Live convention, which
every entry follows:

| field | value |
|---|---|
| `version` | `vX.Y.0` - leading `v`, no build suffix |
| `title` | `CommandSlate` - literally, every entry |
| `body` | short markdown, see below |
| `publishedAt` | the real release moment, from the git tag |

The page sorts by `publishedAt`, newest first, and formats it as the entry's
date. That is why the tag time goes in and why two entries must never share a
second.

## Where things live (all in this repo)

- `tool/release_notes/vX.Y.0.md` - one draft per entry. Frontmatter
  `version`, `title`, `released` (the tag's ISO time with zone), then the body.
- `tool/release_notes.mjs` - validates the drafts, reads what is live, sorts
  every draft into missing, changed or identical, and prints the exact SQL.
  `--write` inserts the missing rows; `--amend` updates the changed ones. Plain
  Node, no packages: `node tool/release_notes.mjs`.
- The Cloudflare CLI runs from the sibling `command-slate-auth` checkout, where
  its config is. The tool finds it next to this repo; pass `--auth-repo <dir>`
  if it is elsewhere. It uses whatever account the operator is signed in to
  and reads no credential, `.env` or secret.

## Steps

1. **Find the version and the range.** `version` in
   `client/package.json` is the current version. The entry covers
   every tag in that minor line: `git tag --sort=v:refname` and
   `git log --oneline vA.B.C..vX.Y.Z` for the gaps. Take the tag time with
   `git for-each-ref --format='%(creatordate:iso-strict)' refs/tags/vX.Y.0`.
2. **Read the source.** `CHANGELOG.md` first (it is already operator-facing),
   git history only to fill a hole. Read the sections for every patch in the
   line, not just `.0`.
3. **Write the draft** at `tool/release_notes/vX.Y.0.md`. Copy the shape of
   the newest existing draft. Rules below.
4. **Check it.** `node tool/release_notes.mjs check vX.Y.0` - the validator
   mirrors the site's renderer and the copy rules, and refuses anything that
   would render as plain text on the page.
5. **Dry run.** `node tool/release_notes.mjs` (no flags). It reads the live
   table, sorts every draft into MISSING, CHANGED and IDENTICAL, prints a
   before/after diff for anything changed, and prints the SQL each flag would
   run. `--no-db` does the same without touching wrangler. Nothing is written.
6. **Review pass, as a stranger.** Re-read every line against the hygiene rule
   below. Cut what fails. Re-run `check`.
7. **Commit the drafts locally** (`docs(changelog): website entry for X.Y.0`).
   Do not push.
8. **Hand over.** Tell the operator, in these words: run
   `node tool/release_notes.mjs` from the repo root to see the SQL, then
   `node tool/release_notes.mjs --write` to insert a new entry, or
   `--amend` to correct one that is already live. Name the versions in each
   group and the ones that will be skipped.

## Writing rules

**Short.** One line per thing the user got. No preamble, no sign-off, no why,
no how it works. Plain verbs: "Faster startup." A minor entry is a handful of
lines; merge near-duplicates, cut anything obvious, tiny or only interesting to
us. A user should skim it in seconds.

**Public.** The page is read by customers and competitors at once. The default
is EXCLUDE: if unsure, leave it out. Never include secrets or identifiers
(keys, URLs of internal endpoints, database or table names, hosting detail,
paths, stack traces); internal names (people, customers, ticket keys, branch
names, hashes, repo names, codenames); security detail beyond "a security
fix"; anything unreleased, experimental, flagged or staff-only; anything
embarrassing (how long a bug was live, how many were affected, blame,
apologies, jokes from commits); third-party vendors, pricing or partners; pure
internals (refactors, tests, CI, dependency bumps, build tooling). Releases
that only fixed the build get no line at all.

**Copy.** British English (colour, organise, behaviour, licence as the noun).
No em or en dashes - a spaced hyphen. Name surfaces the way the product does
(director chat, Settings, the graph), never files or classes.

**Markdown.** The site renders a small subset and shows everything else as
literal text. Use only: `### New`, `### Improved`, `### Fixed`, `### Removed`
headings (only the ones with items); `- ` bullets, one line each, flush left;
an optional one-line "Covers X to Y." opener when patches are folded in;
`**bold**`, `*italic*`, `` `code` ``, `[text](https://...)`. No tables,
blockquotes, HTML, horizontal rules, nested lists or hard-wrapped lines - a
newline inside a paragraph renders as a line break.

**Images.** At most one per entry, and only for an entry that introduced
something worth seeing: a new screen, panel, view or redesign. Fixes and
performance get none. Put it on its own line under the "Covers" opener, or
first when there is none, with alt text saying what is shown:

```markdown
![The graph tab in Kanban view, with threads in columns by status](https://commandslate.ai/release-media/0-23-0-kanban.png)
```

The renderer emits an `<img>` only for `https://commandslate.ai`, so the file
must live in the website repo at `public/release-media/<version>-<what>.png`.
Ship dark theme, 1600 px wide, under 300 KB. **Order matters:** commit the
image, get the website deployed, and only then insert the note - a note
published first shows a broken image until the deploy lands.

**Taking a screenshot.** Prefer the component's Storybook story
(`cd client && npm run storybook`) on seeded sample data: no account,
no agents, no spend, and nothing to mask. Where a story cannot show it, run
the real app (`npm run dev`) with `COMMANDSLATE_DATA_DIR` set to a scratch
folder seeded with a `workspaces.json`. Close the instance afterwards and
leave the operator's own workspace alone.

**Every image gets read at full size before it is referenced.** The
Development tools page prints real tool paths under the user's home folder;
crop above them. Also check for the account name or e-mail, real repo or client
names, branch names, the update badge in the title bar, usage bars in the
status strip and hanging tooltips. Anything found means recapture or crop, not
publish.

Example (`tool/release_notes/v0.26.0.md`):

```markdown
---
version: v0.26.0
title: CommandSlate
released: 2026-09-04T10:42:16+01:00
---
### Fixed
- Dropping a file onto an agent pane works again. An image dragged from a browser is saved and its path typed.
- Clicking one thread no longer sets other threads' panes spinning.
```

## The write, for the operator

`node tool/release_notes.mjs --write` does, in order, and stops at the first
failure:

1. Validates every draft and reads the live table. Versions already present
   are skipped, so a rerun after a partial failure inserts only what is
   missing.
2. Exports the whole `releaseNote` table with wrangler to
   `~/commandslate-release-notes-backups/releaseNote-<timestamp>.sql` and
   writes the exact SQL beside it. If the export fails, nothing is written.
3. Prints the SQL - INSERT statements only, one per row, rows already
   published with their real dates - and asks you to type `insert N`.
4. Runs the file through wrangler as one batch (wrangler asks its own remote-
   write confirmation too), then reads the table back and lists exactly which
   versions landed.

## Fixing an entry that is already live

A typo in a published entry is fixed by editing its draft file and running the
amend path. Never hand-edit the row.

`node tool/release_notes.mjs --amend` updates the **title and body** of every
entry whose row already exists and differs from its draft. It is a separate
flag from `--write` and neither implies the other: `--write` only inserts what
is missing, `--amend` only updates what differs, and `--amend` never creates a
row. A draft with no row is an insert, so if a version is not appearing, that
is `--write`, not this.

The dry run (no flags) sorts every draft into **MISSING**, **CHANGED** and
**IDENTICAL**, and prints a before/after diff for each changed entry, so you
can read exactly what would move before anything does. `--amend` then takes the
same ceremony as `--write`: it backs the table up first and stops if that
fails, prints the SQL, asks you to type `amend N`, and reads the table back
afterwards to say which entries actually changed.

**An amendment cannot move an entry or change its date.** It never touches
`id`, `product`, `version`, `status`, `publishedAt` or `createdAt`, so the feed
order and the displayed date are exactly what they were. Only `updatedAt` moves
with the edit, which is that column's purpose and is never shown publicly.

**The guard is two guards, not one loosened one.** The insert path still
refuses the word UPDATE outright. The amend path accepts only the single
statement shape the tool generates - `UPDATE releaseNote SET title, body,
updatedAt WHERE product AND version` - so an UPDATE missing the version pin,
one touching another column, one against another table, or one written by hand
is refused before it reaches wrangler. DELETE, DROP, ALTER and the rest are
refused on both paths, always. The tool never emits a schema change.

**An amendment is a public edit to a live page.** The same hygiene review
applies to the new wording as to a new entry: read it as a stranger would, keep
it short, and cut anything internal, identifying, security-specific or
unreleased. Correcting one line is not a reason to skip that pass on the lines
around it.

**Undo.** The inserted rows are identifiable by their `version` values, which
the run prints. Remove them by version, or restore from the export the run
named. The public page and the API cache for five minutes, so a change shows
within that.

## Failure cases

- **Entry already live for that version:** `--write` skips it. To change one,
  edit its draft and use `--amend` (see above) rather than the admin page, so
  the draft file and the live row cannot drift apart.
- **Auth checkout not found:** `--auth-repo <dir>`, or `--no-db` for an
  offline dry run.
- **Wrangler not signed in or the read fails:** the tool stops before
  comparing or writing. `npx wrangler whoami` in the auth checkout says who
  is signed in. It never falls back to anything.
- **No tag to diff from:** use the previous minor's `.0` tag as the base, and
  say in the report that the range was taken from tags rather than the
  changelog.
- **Two drafts with the same release second:** `check` fails; fix the
  `released` value from the tag.
