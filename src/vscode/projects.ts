// The Eidos projects a window shows (B-K57): the projects of the Eidos
// workspace file at the top of an open folder, in its order and by its names,
// then the projects found in the open folders it does not speak for, then the
// projects joined for the session by opening one of their files. It keeps the
// focus and the last project used for the window, says which project a command
// means, and reads each project only once it is needed, the rest in the
// background once the window is quiet (REQ14). A project is in use while it is
// on screen: focused or shown alone, its root open in a view that shows, a file
// of it in a visible editor, or its board showing. Only then is a change to it
// read and checked at once; any other project marks the change for its next need.
import * as vscode from 'vscode';
import path from 'node:path';
import { homedir } from 'node:os';
import type { EidosCli } from '../core/cli.ts';
import { firstLine, CliError } from '../core/cli.ts';
import { EidosProject } from './project.ts';
import type { Notices } from './notices.ts';
import type { Entity } from '../core/model.ts';
import { readKnownProjects, readWorkspaceShow } from '../core/shapes.ts';
import type { KnownProject, WorkspaceShow } from '../core/shapes.ts';
import { chooseWorkspaceFile, findProjectRoots, findRootAbove, foldersToScan, isInside, keyOf, matchesKey, pathKey, projectList, workspaceExtension, workspaceFilesIn } from '../core/workspace.ts';
import type { ListedProject, ProjectKey } from '../core/workspace.ts';
import { commandTarget, idMatches } from '../core/targets.ts';
import { ReadQueue } from '../core/readQueue.ts';

// What the window keeps between sessions (context.workspaceState)
const focusState = 'eidos.focus';
const lastUsedState = 'eidos.lastUsed';
const workspaceFileState = 'eidos.workspaceFile';

// How long the window stays quiet before a project nobody uses is read in the background
const quietMs = 2000;

export interface Shown {
  entry: ListedProject;
  // null for a project of the workspace that is not on this computer
  project: EidosProject | null;
}

export interface ReadLogEntry {
  root: string;
  why: 'need' | 'background';
  at: number;
}

// The project a command was run on: a project, or a tree item or a message carrying one
export function projectOf(value: unknown): EidosProject | null {
  if (value instanceof EidosProject) return value;
  if (typeof value === 'object' && value !== null && 'project' in value && value.project instanceof EidosProject) return value.project;
  return null;
}

export class Projects implements vscode.Disposable {
  // every project with a folder here, in the order the views show them
  all: EidosProject[] = [];
  // every project the views list, those not on this computer among them
  entries: Shown[] = [];
  workspace: WorkspaceShow | null = null;
  // every workspace file at the top of an open folder, for Switch Workspace
  workspaceFiles: string[] = [];
  readonly cli: EidosCli;
  readonly queue: ReadQueue<EidosProject>;
  // each read as it started, for the Extension Development Host's checks
  readonly readLog: ReadLogEntry[] = [];
  private readonly notices: Notices;
  private readonly state: vscode.Memento;
  private readonly byRoot = new Map<string, EidosProject>();
  private discovered: string[] = [];
  private joined: string[] = [];
  private known: KnownProject[] = [];
  private readonly noProjectAt = new Set<string>();
  private discovering: Promise<void> | null = null;
  private discoverAgain = false;
  private readonly changedProjects = new vscode.EventEmitter<void>();
  private readonly changedAny = new vscode.EventEmitter<EidosProject>();
  private readonly checkedAny = new vscode.EventEmitter<EidosProject>();
  private readonly filteredAny = new vscode.EventEmitter<EidosProject>();
  readonly onDidChangeProjects = this.changedProjects.event;
  readonly onDidChangeProject = this.changedAny.event;
  readonly onDidCheckProject = this.checkedAny.event;
  readonly onDidFilterProject = this.filteredAny.event;
  private readonly perProject = new Map<EidosProject, vscode.Disposable[]>();
  private readonly disposables: vscode.Disposable[] = [];
  // what else puts a project on screen: a view with its root open, a board showing
  private readonly onScreenTests = new Set<(project: EidosProject) => boolean>();
  private readonly onScreen = new Set<EidosProject>();
  private rediscoverTimer: NodeJS.Timeout | undefined;

  constructor(cli: EidosCli, notices: Notices, state: vscode.Memento) {
    this.cli = cli;
    this.notices = notices;
    this.state = state;
    this.queue = new ReadQueue<EidosProject>({
      read: (project) => project.ensureRead(),
      needsRead: (project) => project.needsRead,
      inUse: (project) => this.inUse(project),
      // a project changed while nobody looked at it waits for its next need (REQ14)
      readsInBackground: (project) => project.needsRead && project.index === null,
      quietMs,
      started: (project, why) => {
        this.readLog.push({ root: project.root, why, at: Date.now() });
        if (why === 'background') this.notices.log(`reading ${project.name} in the background`);
      },
    });
    // a workspace file at the top of an open folder, changed from the app, the shell, or git (REQ4)
    const workspaceFiles = vscode.workspace.createFileSystemWatcher(`*${workspaceExtension}`);
    const changed = () => this.rediscoverSoon();
    this.disposables.push(workspaceFiles, workspaceFiles.onDidChange(changed), workspaceFiles.onDidCreate(changed), workspaceFiles.onDidDelete(changed));
  }

  rediscoverSoon(delay = 300): void {
    clearTimeout(this.rediscoverTimer);
    this.rediscoverTimer = setTimeout(() => void this.discover(), delay);
  }

  // Finds the projects again; one asked for while it runs follows it
  discover(): Promise<void> {
    if (this.discovering) {
      this.discoverAgain = true;
      return this.discovering;
    }
    this.discovering = (async () => {
      try {
        do {
          this.discoverAgain = false;
          await this.discoverOnce();
        } while (this.discoverAgain);
      } finally {
        this.discovering = null;
      }
    })();
    return this.discovering;
  }

  private async discoverOnce(): Promise<void> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file').map((folder) => folder.uri.fsPath);
    const candidates = (await Promise.all(folders.map((folder) => workspaceFilesIn(folder)))).flat();
    this.workspaceFiles = candidates;
    const chosen = chooseWorkspaceFile(candidates, this.state.get<string>(workspaceFileState) ?? null);
    const ready = this.cli.status === 'ready';
    let workspace: WorkspaceShow | null = null;
    if (chosen && ready) workspace = await this.readWorkspace(chosen);
    this.workspace = workspace;
    const governed = workspace && chosen ? path.dirname(chosen) : null;
    const scanned = await Promise.all(foldersToScan(folders, governed).map((folder) => findProjectRoots(folder)));
    this.discovered = scanned.flat();
    if (ready) {
      this.known = await this.cli.json(['projects'], readKnownProjects, { cwd: homedir() }).catch((error: unknown) => {
        this.notices.log(`projects: ${error instanceof Error ? error.message : String(error)}`);
        return this.known;
      });
    }
    this.noProjectAt.clear();
    await this.rebuild(candidates.length > 0);
    if (ready) this.startReads();
  }

  // REQ4: a workspace file that cannot be read says why once, and the projects in its folder show instead
  private async readWorkspace(file: string): Promise<WorkspaceShow | null> {
    try {
      return await this.cli.json(['workspace', 'show', file], readWorkspaceShow, { cwd: path.dirname(file) });
    } catch (error) {
      const reason = error instanceof CliError ? firstLine(error.stderr) || error.message : error instanceof Error ? error.message : String(error);
      this.notices.notifyOnce(`workspace:${file}:${reason}`, `Eidos: the Eidos workspace ${path.basename(file)} cannot be read, so the projects in its folder show instead: ${reason}`, 'warning');
      return null;
    }
  }

  // The list again from what discovery last found, as a project joins or leaves
  private async rebuild(hasWorkspaceFile = this.workspaceFiles.length > 0): Promise<void> {
    const list = projectList({ workspace: this.workspace, discovered: this.discovered, joined: this.joined, known: this.known });
    const kept = new Set<EidosProject>();
    for (const entry of list) {
      if (!entry.root) continue;
      let project = this.byRoot.get(pathKey(entry.root));
      if (!project) project = this.create(entry.root, entry.name, entry.id);
      project.name = entry.name;
      if (entry.id) project.id = entry.id;
      kept.add(project);
    }
    for (const project of [...this.byRoot.values()]) {
      if (!kept.has(project)) this.forget(project);
    }
    this.entries = list.map((entry) => ({ entry, project: entry.root ? (this.byRoot.get(pathKey(entry.root)) ?? null) : null }));
    this.all = this.entries.map((shown) => shown.project).filter((project): project is EidosProject => project !== null);
    await Promise.all([
      vscode.commands.executeCommand('setContext', 'eidos.active', list.length > 0 || hasWorkspaceFile),
      vscode.commands.executeCommand('setContext', 'eidos.hasWorkspace', this.workspace !== null),
      vscode.commands.executeCommand('setContext', 'eidos.manyWorkspaces', this.workspaceFiles.length > 1),
      vscode.commands.executeCommand('setContext', 'eidos.manyProjects', this.all.length > 1),
      vscode.commands.executeCommand('setContext', 'eidos.focused', this.focused !== null),
    ]);
    this.changedProjects.fire();
  }

  private create(root: string, name: string, id: string | null): EidosProject {
    const project = new EidosProject(root, name, id, this.cli, this.notices, { inUse: (asked) => this.inUse(asked) });
    this.perProject.set(project, [
      project.onDidChange(() => this.changedAny.fire(project)),
      project.onDidCheck(() => this.checkedAny.fire(project)),
      project.onDidFilter(() => this.filteredAny.fire(project)),
    ]);
    this.byRoot.set(pathKey(root), project);
    return project;
  }

  private forget(project: EidosProject): void {
    // its findings leave Problems with it
    project.findings = [];
    this.checkedAny.fire(project);
    for (const disposable of this.perProject.get(project) ?? []) disposable.dispose();
    this.perProject.delete(project);
    this.queue.forget(project);
    this.onScreen.delete(project);
    this.byRoot.delete(pathKey(project.root));
    project.dispose();
  }

  // The projects on screen read at once, then the rest in the background
  private startReads(): void {
    this.screenChanged();
    this.queue.queue(this.all);
  }

  // Reads the project if it needs it. Being needed (searched, a command's target) does not put it in use.
  need(project: EidosProject): Promise<void> {
    return this.queue.need(project);
  }

  // Whether the project is on screen now (REQ14)
  inUse(project: EidosProject): boolean {
    if (this.focused === project) return true;
    const shown = this.shownProjects();
    if (shown.length === 1 && shown[0] === project) return true;
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme === 'file' && this.forFile(editor.document.uri.fsPath) === project) return true;
    }
    for (const test of this.onScreenTests) {
      if (test(project)) return true;
    }
    return false;
  }

  // A view, a board, or anything else that can put a project on screen says when it may have
  addOnScreen(test: (project: EidosProject) => boolean): vscode.Disposable {
    this.onScreenTests.add(test);
    return new vscode.Disposable(() => this.onScreenTests.delete(test));
  }

  // Something on screen changed: a project coming back into use is read, and checked if it changed while away; one
  // leaving keeps the read or check it was waiting for as a mark
  screenChanged(): void {
    if (this.cli.status !== 'ready') return;
    for (const project of this.all) {
      const now = this.inUse(project);
      const was = this.onScreen.has(project);
      if (now && !was) {
        this.onScreen.add(project);
        void this.enterUse(project);
      } else if (!now && was) {
        this.onScreen.delete(project);
        project.leaveUse();
      }
    }
  }

  private async enterUse(project: EidosProject): Promise<void> {
    await this.need(project);
    if (project.index && project.checkStale && this.inUse(project)) project.scheduleCheck(0);
  }

  // Redraws every view, after the eidos the extension runs changed
  refresh(): void {
    this.changedProjects.fire();
  }

  // Refresh: the projects found again, those in use read again now, the others when next needed
  async reread(): Promise<void> {
    await this.discover();
    await Promise.all(
      this.all.map((project) => {
        project.markDirty();
        if (this.inUse(project)) return project.ensureRead().then(() => project.scheduleCheck(0));
        return Promise.resolve();
      }),
    );
  }

  // ── Focus, the last used, and which project a command means ─────────────

  get focusedShown(): Shown | null {
    const key = this.state.get<ProjectKey>(focusState);
    if (!key) return null;
    return this.entries.find((shown) => shown.project !== null && matchesKey(key, shown.entry)) ?? null;
  }

  // The focused project, or null for All projects; a focused project that is gone shows All projects until it is back
  get focused(): EidosProject | null {
    return this.focusedShown?.project ?? null;
  }

  async setFocus(project: EidosProject | null): Promise<void> {
    await this.state.update(focusState, project ? keyOf(project) : undefined);
    await vscode.commands.executeCommand('setContext', 'eidos.focused', this.focused !== null);
    this.changedProjects.fire();
    this.screenChanged();
    if (project) await this.need(project);
  }

  // What Core and Backlog show: the focused project, else every one
  shownEntries(): Shown[] {
    const focused = this.focusedShown;
    if (focused) return [focused];
    return this.entries;
  }

  shownProjects(): EidosProject[] {
    return this.shownEntries()
      .map((shown) => shown.project)
      .filter((project): project is EidosProject => project !== null);
  }

  // What a view's title says it shows (REQ6)
  scopeLabel(): string {
    const focused = this.focusedShown;
    if (focused) return focused.entry.name;
    if (this.entries.length > 1) return 'All projects';
    return this.entries[0]?.entry.name ?? '';
  }

  entryOf(project: EidosProject): ListedProject | undefined {
    return this.entries.find((shown) => shown.project === project)?.entry;
  }

  get lastUsed(): EidosProject | null {
    const key = this.state.get<ProjectKey>(lastUsedState);
    if (!key) return null;
    return this.all.find((project) => matchesKey(key, project)) ?? null;
  }

  async markUsed(project: EidosProject): Promise<void> {
    if (matchesKey(this.state.get<ProjectKey>(lastUsedState), project)) return;
    await this.state.update(lastUsedState, keyOf(project));
  }

  // The project a command acts on (REQ8), read before it is handed back: the item it was run on, the open file's, the
  // focused one, the last used, and only when none of these answers, the one picked
  async target(given?: unknown, placeHolder = 'Which Eidos project?'): Promise<EidosProject | undefined> {
    const active = vscode.window.activeTextEditor?.document.uri;
    const openFile = active?.scheme === 'file' ? this.forFile(active.fsPath) : undefined;
    const chosen = commandTarget({ given: this.given(given), openFile, focused: this.focused, lastUsed: this.lastUsed, all: this.all });
    const project = chosen ?? (await this.pick(placeHolder));
    if (!project) return undefined;
    await this.markUsed(project);
    await this.need(project);
    return project;
  }

  // The project a command was run on: a project, an item carrying one, or a hover's link naming its folder
  private given(value: unknown): EidosProject | null {
    const project = projectOf(value);
    if (project) return project;
    if (typeof value === 'object' && value !== null && 'root' in value && typeof value.root === 'string') {
      const root = value.root;
      return this.all.find((candidate) => isInside(root, candidate.root) && isInside(candidate.root, root)) ?? null;
    }
    return null;
  }

  async pick(placeHolder = 'Which Eidos project?', among: readonly EidosProject[] = this.all): Promise<EidosProject | undefined> {
    if (among.length <= 1) return among[0];
    const chosen = await vscode.window.showQuickPick(
      among.map((project) => ({ label: project.name, description: project.root, project })),
      { placeHolder },
    );
    return chosen?.project;
  }

  // ── Files and ids ───────────────────────────────────────────────────────

  // The project a file is in, the innermost where one project sits inside another's folder
  forFile(file: string): EidosProject | undefined {
    let found: EidosProject | undefined;
    for (const project of this.all) {
      if (!project.contains(file)) continue;
      if (!found || project.root.length > found.root.length) found = project;
    }
    return found;
  }

  // A file opened in the editor: its project is needed, and one the views do not list joins them for the session (REQ3)
  async openedFile(file: string): Promise<EidosProject | undefined> {
    let project = this.forFile(file);
    if (!project && this.cli.status === 'ready') {
      const dir = pathKey(path.dirname(file));
      if (this.noProjectAt.has(dir)) return undefined;
      const root = await findRootAbove(file);
      if (!root) {
        this.noProjectAt.add(dir);
        return undefined;
      }
      if (!this.joined.some((joined) => pathKey(joined) === pathKey(root))) {
        this.joined.push(root);
        await this.rebuild();
        this.screenChanged();
      }
      project = this.forFile(file);
    }
    if (!project) return undefined;
    await this.markUsed(project);
    await this.need(project);
    return project;
  }

  entityAt(file: string): { project: EidosProject; entity: Entity } | undefined {
    const project = this.forFile(file);
    const entity = project?.index?.atFile(file);
    if (!project || !entity) return undefined;
    return { project, entity };
  }

  // Every project an id means (REQ10): the one of the file it was found in when it has it, else every other that has it
  findAll(id: string, near?: string): Array<{ project: EidosProject; entity: Entity }> {
    const nearProject = near ? this.forFile(near) : undefined;
    const matches = idMatches(nearProject, this.all, (project) => project.index?.find(id) !== undefined);
    const found: Array<{ project: EidosProject; entity: Entity }> = [];
    for (const project of matches) {
      const entity = project.index?.find(id);
      if (entity) found.push({ project, entity });
    }
    return found;
  }

  find(id: string, near?: string): { project: EidosProject; entity: Entity } | undefined {
    return this.findAll(id, near)[0];
  }

  // ── Changing the Eidos workspace (REQ12), by the `eidos workspace` command a person would run ─────

  // the projects this machine knows (`eidos projects --json`), for Add Project to Workspace
  get knownProjects(): readonly KnownProject[] {
    return this.known;
  }

  get workspaceFile(): string | null {
    return this.workspace?.file ?? null;
  }

  private async runWorkspace(args: string[], cwd: string): Promise<boolean> {
    try {
      await this.cli.run(['workspace', ...args], { cwd });
      return true;
    } catch (error) {
      this.notices.show(`Eidos: \`eidos workspace ${args[0] ?? ''}\` failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return false;
    } finally {
      await this.discover();
    }
  }

  async addToWorkspace(folders: string[]): Promise<boolean> {
    const file = this.workspaceFile;
    if (!file || folders.length === 0) return false;
    return this.runWorkspace(['add', file, ...folders], path.dirname(file));
  }

  async removeFromWorkspace(entry: ListedProject): Promise<boolean> {
    const file = this.workspaceFile;
    if (!file || !entry.id) return false;
    return this.runWorkspace(['remove', file, entry.id], path.dirname(file));
  }

  async locateInWorkspace(entry: ListedProject, folder: string): Promise<boolean> {
    const file = this.workspaceFile;
    if (!file || !entry.id) return false;
    return this.runWorkspace(['locate', file, entry.id, folder], path.dirname(file));
  }

  // A new workspace file at the top of `folder`, holding the projects shown, and from now on the window's workspace
  async newWorkspace(folder: string, name: string): Promise<boolean> {
    const file = path.join(folder, `${name.trim().replace(/[\\/:*?"<>|]+/g, '-')}${workspaceExtension}`);
    const roots = this.all.map((project) => project.root);
    await this.state.update(workspaceFileState, file);
    try {
      await this.cli.run(['workspace', 'new', file, '--name', name.trim()], { cwd: folder });
    } catch (error) {
      this.notices.show(`Eidos: \`eidos workspace new\` failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return false;
    }
    if (roots.length === 0) {
      await this.discover();
      return true;
    }
    return this.runWorkspace(['add', file, ...roots], folder);
  }

  async switchWorkspace(file: string): Promise<void> {
    await this.state.update(workspaceFileState, file);
    await this.discover();
  }

  dispose(): void {
    clearTimeout(this.rediscoverTimer);
    this.queue.dispose();
    for (const project of [...this.byRoot.values()]) this.forget(project);
    for (const disposable of this.disposables) disposable.dispose();
    this.changedProjects.dispose();
    this.changedAny.dispose();
    this.checkedAny.dispose();
    this.filteredAny.dispose();
  }
}
