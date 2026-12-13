# client/src/renderer/source-control

Source Control, a surface of the deck: the thread's repos, their deploys,
then the picked repo. Every git read and write is an engine request; this
folder runs no git. CI checks are a separate surface (`checks/`, `ci/`).

## Top level

- `SourceControl.tsx`: the surface: repo list, deploys, the picked repo.
- `Repo.tsx`: the picked checkout: branch bar, ship button, changes, the
  graph, and the dialogs it opens over itself.
- `useRepo.ts`: the checkout's status and graph log, reread as the engine
  says they moved.
- `useShipSteps.tsx`: runs what a ship button step was pressed for (asks
  first when it lands on the target, opens the PR dialog or CLI setup).
- `shipText.ts`: pull request or merge request, by host.
- `gitStatus.ts`: one file on one side of the index.
- `gitGraph.ts`: the graph's lane layout over a topo-ordered log.
- `gitDetail.ts`: commit detail and merge-conflict reads.
- `diffSummary.ts`: a branch against its target, for the Diff dialog, and
  the message a review sends to the agent.
- `mergeTargets.ts`: remote branches a request can go into.
- `deploy.ts`: the deploy plugins' engine requests (targets, sign-in,
  previews, production, logs, secrets).

## _components/

- The panel: `Section`, `BranchBar`, `ChangeRow`, `ShipButton`,
  `GraphDock`, `Graph`, `CommitCard`.
- Dialogs: `BranchDialog`, `CommitDetail`, `DiffDialog` (with `DiffFile`,
  `DiffView`), `PullRequestDialog`, `CliSetupDialog`, `WorktreesDialog`,
  `Conflicts`.
- Deploys: `Deploy`, `DeployDialogs`.
