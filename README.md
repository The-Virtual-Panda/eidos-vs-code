# Eidos MD Specs and Backlog

The developer's workflow with [Eidos](https://eidosmd.com) without leaving the editor: the specs and tasks that
say what to build in a sidebar, edited in VS Code's own markdown editor with a Properties panel beside them, a
board of the backlog, `eidos check`'s findings in Problems, and blueprint and task ids that hover and open
anywhere in the workspace.

![A spec open in VS Code's markdown editor, its frontmatter as a form in Properties, the Core and the Backlog beneath](media/screenshots/sidebar.png)

It turns on in a window whose folders hold an Eidos project (a `.eidos/` folder) or an Eidos workspace file
(`.eidos-workspace`), and it stands where any outside tool could: every read is a command of the `eidos` CLI run with `--json`, and every
write is the command a person would run, so a project changed from VS Code is the same as one changed in Eidos
MD or from the shell. Authoring the Core (new blueprints, moving them, the framework) stays in Eidos MD and the
CLI.

It needs the `eidos` CLI, 0.38 or later, and offers to install it when there is none (see
[Which eidos it runs](#which-eidos-it-runs)).

## Projects and Eidos workspaces

A folder of repositories, each with its own Eidos project, shows them all:

- **An Eidos workspace file** at the top of a folder open in VS Code (the `.eidos-workspace` file Eidos MD and
  `eidos workspace` keep) names the projects, in its order and by its names, those kept outside the folder among
  them. It speaks for its folder and everything beneath it; a folder open beside it is searched as below, its
  projects after the workspace's. With more than one workspace file, **Switch Workspace** chooses, and the window
  remembers the choice. A project of the workspace that is not on this computer is listed with **Locate Folder**.
- **With no workspace file**, every project up to three folders below the open folder shows, passing over hidden
  folders, `node_modules`, build output (`dist`, `build`, `out`, `target`, `vendor`), tests, fixtures, trials, and
  seeds.
- **Opening a file of a project no one listed** adds it for the session, with **Add to Workspace** in its menu.
  The workspace file changes only when you ask: **Add Project to Workspace**, **Remove from Workspace**, **Locate
  Folder**, and **New Workspace** (from the projects shown) each run the `eidos workspace` command a person would.

With several projects, Core and Backlog show a root per project, under its name and with its own icon where VS
Code has one. **Focus Project** narrows both to one project, or back to **All projects**, and the view's title
names what it shows. Opening a blueprint or a task selects it in its view. A command acts on the project it was
run on, else the open file's, else the focused one, else the last one used, and asks only when none answers.
**Go to Blueprint** and **Go to Task** search every project (or the focused one), each result under its project;
`jira:` before the words searches the projects whose name has a word starting `jira`. An id written in a file is
looked for in that file's project first; one held by several other projects hovers and opens with each. The
board shows one project, and its header changes which.

A project is read when it is first needed (focused, opened in a view, searched, or a file of it opened), and the
rest one at a time once the window is quiet, so ids hover everywhere and a workspace of many projects starts as
fast as one. `eidos check` runs for the projects in use; **Run Check** checks every project in scope.

## What it adds

- **The Eidos activity**: **Properties**, which follows the blueprint or task open in the editor and edits its
  frontmatter as a form typed by the framework (a select for an option list, a status, or a priority, chips for a
  list, the id and the stamped dates read-only); **Core**, each collection's blueprints by category; and
  **Backlog**, the tasks by status in board order, filtered by board, milestone, assignee, **Assigned to me**, and
  a search.
- **Open Board**: the backlog's board in an editor tab. Drag a card to another column to set its status.
- **In a task**: a CodeLens to tick each open checklist line (`eidos backlog check`) and to append a note
  (`eidos backlog set --append`).
- **Problems**: `eidos check`'s findings on the files they name, refreshed on save.
- **Ids**: `B-A45` or `T-W85` anywhere hovers with its title, summary, and status, and opens with Go to Definition
  or a ⌘-click; `B-A45 REQ6` opens at that requirement.
- **Open in Eidos**: the blueprint or task open in the editor, at its page in Eidos MD (0.22 or later), by the
  app's `eidosmd://open` link.
- **Go to Blueprint**, **Go to Task**, and **New Task**, and every action as an `Eidos:` command.

A write is never made over unsaved edits: the extension asks you to save the file first.

**A task**, with its status, priority, and checklist in Properties and a CodeLens to tick the next line:

![A task open with Properties showing its title, type, status, and priority, and Tick #3 over the open checklist line](media/screenshots/task.png)

**The board**, a column per status, filtered as the Backlog view is:

![The board in an editor tab: To Do, In Progress, In Review, and Done, each card with its id, type, priority, and blueprint](media/screenshots/board.png)

**An id in code** hovers with the blueprint's title, summary, status, and the requirement it names:

![A comment naming B-V63 REQ2 in a TypeScript file, hovering with Resume Playback, its summary, and In Progress](media/screenshots/hover.png)

**`eidos check`** in Problems, on the files each finding names:

![The Problems panel listing eidos check findings under each file, with the spec they name open above](media/screenshots/problems.png)

The pictures show Reelhouse, a made-up streaming product.

## Which eidos it runs

The extension runs the `eidos` CLI you installed, 0.38 or later (the version `package.json` names under
`eidos.minimum`). It looks for it on the PATH, then where the install script puts it (`~/.local/bin`, or
`%LOCALAPPDATA%\Programs\eidos` on Windows). When there is none, the Eidos sidebar offers **Install the Eidos
CLI**, which runs the CLI's own install command in a terminal:

```bash
curl -fsSL https://eidosmd.com/install | sh
```

On Windows it runs `irm https://eidosmd.com/install.ps1 | iex`. When the one installed is older than the
extension reads, it offers **Update eidos**, which runs `eidos version update`. The setting **Eidos: Path**
(`eidos.path`) points it at an `eidos` installed elsewhere, or one being developed.

In a project, `eidos` runs as the version the project pins (`eidos version pin`), as it does in a terminal, so
VS Code, the shell, CI, and agents all write with one version. A project pinning a version older than the
extension reads runs as the installed `eidos` instead, and the extension says so once.

## Develop

```bash
pnpm install
pnpm build
pnpm check              # TypeScript
pnpm test               # unit tests
pnpm test:host test/host/project   # the Extension Development Host checks, on a copy of the project (any Eidos project works)
pnpm test:host:workspace test/host/project   # the same, on a folder of copies of it under an Eidos workspace file
pnpm package            # the VSIX, one for every platform
node scripts/screenshots/run.mjs <project>  # the poses the README's pictures show, for capturing them again
```

The tests and a development build run the `eidos` you installed. With VS Code already open, point `VSCODE_PATH`
at another copy (the download in `.vscode-test/`) so the tests start their own. Press F5 with the repository open to run it in
an Extension Development Host.

What the CLI does not publish yet, and how the extension stands in for it, is in [docs/gaps.md](docs/gaps.md).

## Release

A release is a version tag. Set `version` in `package.json`, add its entry to `CHANGELOG.md` (the release notes
are read from it), commit, and push `v<version>`: the Release workflow tests, packages the VSIX, attaches it to
the tag's GitHub release, and publishes it to Open VSX by trusted publishing. Run by hand from
Actions, it only tests and packages.

## License

The extension is MIT (see [LICENSE](LICENSE)). It carries no part of the `eidos` CLI, which you install on its
own under its own license.
