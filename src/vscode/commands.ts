// Every action as an `Eidos:` command (REQ16): Go to Blueprint and Go to Task
// across the projects in scope (REQ11, B-K57 REQ9), New Task (REQ8), the
// checklist and the notes (REQ6), the check (REQ9), the backlog's filters
// (REQ2), the board (REQ5), Open in Eidos, and the window's projects: Focus,
// Switch Workspace, and the changes to the Eidos workspace file (B-K57 REQ6, REQ12).
import * as vscode from 'vscode';
import path from 'node:path';
import { readBlueprintIds, readTask, readTaskIds } from '../core/shapes.ts';
import type { Blueprint, Task } from '../core/shapes.ts';
import { boardTypes, findBoard, statusColor } from '../core/model.ts';
import type { Entity } from '../core/model.ts';
import { taskLayout } from '../core/text.ts';
import { openLink } from '../core/links.ts';
import { mapBounded, parseScope } from '../core/targets.ts';
import { folderTitle, samePath } from '../core/workspace.ts';
import type { ListedProject } from '../core/workspace.ts';
import { projectOf } from './projects.ts';
import type { Projects } from './projects.ts';
import type { EidosProject } from './project.ts';
import type { Notices } from './notices.ts';
import { BoardPanel } from './boardPanel.ts';
import { locate, sectionsOf } from './editorFeatures.ts';
import type { EidosCli } from '../core/cli.ts';

interface Context {
  projects: Projects;
  notices: Notices;
  cli: EidosCli;
  extensionUri: vscode.Uri;
}

export function registerCommands(context: Context): vscode.Disposable[] {
  const { projects, notices } = context;
  const register = (name: string, run: (...args: never[]) => unknown) =>
    vscode.commands.registerCommand(name, async (...args: never[]) => {
      try {
        await run(...args);
      } catch (error) {
        notices.show(`Eidos: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    });

  return [
    register('eidos.openId', (id: string, near?: string, requirement?: string | null, root?: string) => openId(projects, id, near, requirement ?? null, root)),
    register('eidos.goToBlueprint', () => goTo(projects, 'blueprints')),
    register('eidos.goToTask', () => goTo(projects, 'tasks')),
    register('eidos.openBoard', async (given?: unknown) => {
      const project = await projects.target(given, 'Open the board of which project?');
      if (project) BoardPanel.show(project, projects, context.extensionUri);
    }),
    register('eidos.newTask', (given?: unknown) => newTask(projects, given)),
    register('eidos.tickChecklistLine', (given?: { file: string; key: string; n: number }) => tick(projects, given)),
    register('eidos.appendNote', (given?: { file: string; key: string }) => appendNote(projects, given)),
    // every project in scope, read first where it was not
    register('eidos.runCheck', async () => {
      await mapBounded(projects.shownProjects(), 2, async (project) => {
        await projects.need(project);
        await project.check();
      });
      await vscode.commands.executeCommand('workbench.actions.view.problems');
    }),
    register('eidos.runFix', (file: string, command: string) => runFix(projects, file, command)),
    register('eidos.openInEidos', (file?: string) => openInEidos(projects, file)),
    register('eidos.refresh', () => projects.reread()),
    register('eidos.filterBacklog', (given?: unknown) => filterBacklog(projects, given)),
    register('eidos.searchBacklog', async (given?: unknown) => {
      const project = await projects.target(given);
      if (!project) return;
      const words = await vscode.window.showInputBox({ title: projects.all.length > 1 ? `Search the Backlog of ${project.name}` : undefined, prompt: 'Search the backlog, as `eidos backlog --search` does', value: project.filter.search });
      if (words !== undefined) project.setFilter({ search: words });
    }),
    register('eidos.toggleAssignedToMe', async (given?: unknown) => {
      const project = await projects.target(given);
      if (!project) return;
      if (!project.index?.snapshot.me) {
        notices.show('Eidos: this machine acts as no user of the project, so Assigned to me has no one to filter by. Set one with `eidos setup --as <alias>`, or `eidos whoami`.', 'warning');
        return;
      }
      project.setFilter({ assignedToMe: !project.filter.assignedToMe });
    }),
    register('eidos.clearBacklogFilters', async (given?: unknown) => {
      const project = await projects.target(given);
      if (project) project.setFilter({ board: null, milestone: null, assignee: null, assignedToMe: false, type: null, priority: null, search: '' });
    }),
    register('eidos.showEidosOutput', () => notices.channel.show()),
    register('eidos.focusProject', (given?: unknown) => focusProject(projects, given)),
    register('eidos.changeFocus', (given?: unknown) => focusProject(projects, given)),
    register('eidos.switchWorkspace', () => switchWorkspace(projects)),
    register('eidos.addProjectToWorkspace', (given?: unknown) => addProject(projects, given)),
    register('eidos.addToWorkspace', (given?: unknown) => addProject(projects, given)),
    register('eidos.removeFromWorkspace', (given?: unknown) => removeProject(projects, given)),
    register('eidos.locateFolder', (given?: unknown) => locateFolder(projects, given)),
    register('eidos.newWorkspace', () => newWorkspace(projects)),
  ];
}

// The workspace's entry a root's menu was opened on
function entryOf(value: unknown): ListedProject | null {
  if (typeof value !== 'object' || value === null || !('entry' in value)) return null;
  const entry = value.entry;
  if (typeof entry !== 'object' || entry === null || !('listed' in entry)) return null;
  return entry as ListedProject;
}

// ── Ids ────────────────────────────────────────────────────────────────────

// An id held by several projects asks which (REQ10); `root` names the project a hover's link was for
async function openId(projects: Projects, id: string, near: string | undefined, requirement: string | null, root?: string): Promise<void> {
  let matches = projects.findAll(id, near);
  if (root) {
    const project = projects.all.find((candidate) => samePath(candidate.root, root));
    const entity = project?.index?.find(id);
    matches = project && entity ? [{ project, entity }] : [];
  }
  if (matches.length === 0) {
    void vscode.window.showWarningMessage(`Eidos: no blueprint or task is ${id}.`);
    return;
  }
  let found = matches[0];
  if (matches.length > 1) {
    const chosen = await vscode.window.showQuickPick(
      matches.map((match) => ({ label: match.project.name, description: titleOf(match.entity), match })),
      { placeHolder: `${id} is in ${matches.length} projects` },
    );
    found = chosen?.match;
  }
  if (!found) return;
  const target = await locate(found.project, found.entity, requirement);
  if (!target) return;
  await vscode.window.showTextDocument(target.uri, { selection: target.range, preview: false });
}

function titleOf(entity: Entity): string {
  return entity.kind === 'blueprint' ? entity.blueprint.title : entity.task.title;
}

// ── Go to Blueprint, Go to Task ────────────────────────────────────────────

export interface SearchResult {
  project: EidosProject;
  tasks: Task[];
  blueprints: Blueprint[];
}

// The projects in scope searched at most three at once, each as `eidos list --search` and `eidos backlog --search` do,
// each answer handed on as it comes (REQ9). With no words, a project's open tasks or its blueprints.
export async function searchProjects(projects: Projects, what: 'blueprints' | 'tasks', query: string, onResult?: (index: number, result: SearchResult, scope: EidosProject[]) => void): Promise<SearchResult[]> {
  const scope = parseScope(query, projects.shownProjects());
  return mapBounded(scope.projects, 3, async (project, index) => {
    const result = await searchProject(projects, project, what, scope.words);
    onResult?.(index, result, scope.projects);
    return result;
  });
}

async function searchProject(projects: Projects, project: EidosProject, what: 'blueprints' | 'tasks', words: string): Promise<SearchResult> {
  await projects.need(project);
  const index = project.index;
  const result: SearchResult = { project, tasks: [], blueprints: [] };
  if (!index) return result;
  const isTask = (task: Task | undefined): task is Task => task !== undefined;
  const isBlueprint = (blueprint: Blueprint | undefined): blueprint is Blueprint => blueprint !== undefined;
  if (!words) {
    if (what === 'tasks') result.tasks = (index.snapshot.backlog?.tasks ?? []).filter((task) => task.open);
    else result.blueprints = index.snapshot.blueprints;
    return result;
  }
  const root = ['--project', project.root];
  const search = ['--search', words];
  const options = { cwd: project.root };
  if (what === 'tasks') {
    const hasBacklog = index.snapshot.backlog !== null;
    const [taskIds, blueprintIds] = await Promise.all([
      hasBacklog ? project.cliJson([...root, 'backlog', ...search], readTaskIds, options) : Promise.resolve([]),
      project.cliJson([...root, 'list', ...search], readBlueprintIds, options),
    ]);
    result.tasks = taskIds.map((id) => index.task(id)).filter(isTask);
    result.blueprints = blueprintIds.map((id) => index.blueprint(id)).filter(isBlueprint);
  } else {
    const ids = await project.cliJson([...root, 'list', ...search], readBlueprintIds, options);
    result.blueprints = ids.map((id) => index.blueprint(id)).filter(isBlueprint);
  }
  return result;
}

type GoItem = vscode.QuickPickItem & { id?: string; project?: EidosProject };

async function goTo(projects: Projects, what: 'blueprints' | 'tasks'): Promise<void> {
  const pick = vscode.window.createQuickPick<GoItem>();
  const several = projects.shownProjects().length > 1;
  const searchWords = what === 'tasks' ? 'Search the tasks, as `eidos backlog --search` does' : 'Search the blueprints, as `eidos list --search` does';
  pick.placeholder = several ? `${searchWords}; a project's name and a colon searches it alone` : searchWords;
  pick.matchOnDescription = true;
  let asked = 0;
  let timer: NodeJS.Timeout | undefined;

  const blueprintItem = (project: EidosProject, blueprint: Blueprint): GoItem => ({ label: `$(file-text) ${blueprint.title}`, description: blueprint.id, detail: blueprint.summary ?? undefined, id: blueprint.id, project, alwaysShow: true });
  const taskItem = (project: EidosProject, task: Task): GoItem => {
    const settings = project.index?.snapshot.backlog?.settings;
    const iconPath = settings ? new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(statusColor(settings, task.status))) : undefined;
    return { label: `$(tasklist) ${task.title}`, description: [task.id, task.status].join(' · '), id: task.id, project, alwaysShow: true, iconPath };
  };
  // each result under its project's name, where the answers span more than one
  const draw = (results: Array<SearchResult | undefined>): GoItem[] => {
    const answered = results.filter((result): result is SearchResult => result !== undefined && result.tasks.length + result.blueprints.length > 0);
    const items: GoItem[] = [];
    for (const result of answered) {
      if (answered.length > 1 || several) items.push({ label: result.project.name, kind: vscode.QuickPickItemKind.Separator });
      items.push(...result.tasks.map((task) => taskItem(result.project, task)));
      const blueprints = result.blueprints.map((blueprint) => blueprintItem(result.project, blueprint));
      if (what === 'tasks' && blueprints.length > 0) items.push({ label: answered.length > 1 || several ? `${result.project.name} · blueprints` : 'blueprints', kind: vscode.QuickPickItemKind.Separator });
      items.push(...blueprints);
    }
    return items;
  };

  const run = async (value: string) => {
    const ask = ++asked;
    pick.busy = true;
    const results: Array<SearchResult | undefined> = [];
    try {
      await searchProjects(projects, what, value, (index, result) => {
        // an answer to an older query is dropped
        if (ask !== asked) return;
        results[index] = result;
        pick.items = draw(results);
      });
      if (ask === asked) pick.items = draw(results);
    } catch (error) {
      if (ask === asked) pick.items = [{ label: `The search failed: ${error instanceof Error ? error.message : String(error)}`, alwaysShow: true }];
    } finally {
      if (ask === asked) pick.busy = false;
    }
  };

  pick.onDidChangeValue((value) => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(value), 200);
  });
  pick.onDidAccept(async () => {
    const chosen = pick.selectedItems[0];
    pick.hide();
    const entity = chosen?.id ? chosen.project?.index?.find(chosen.id) : undefined;
    if (!chosen?.project || !entity) return;
    const target = await locate(chosen.project, entity, null);
    if (target) await vscode.window.showTextDocument(target.uri, { selection: target.range, preview: false });
  });
  pick.onDidHide(() => pick.dispose());
  pick.show();
  void run('');
}

// ── New Task ───────────────────────────────────────────────────────────────

interface NewTaskOptions {
  project?: EidosProject;
  blueprint?: string;
  board?: string | null;
}

function newTaskOptions(value: unknown): NewTaskOptions {
  if (typeof value !== 'object' || value === null) return {};
  if ('blueprint' in value || 'board' in value) return value as NewTaskOptions;
  return {};
}

const changeProject: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('layers'), tooltip: 'Change Project' };
const changeProjectAction = 'Change Project';

// A Quick Pick step whose answer is the item, the Change Project button, or nothing when it was dismissed
function askPick<T extends vscode.QuickPickItem>(items: T[], title: string, placeholder: string, buttons: vscode.QuickInputButton[]): Promise<T | 'change' | undefined> {
  return new Promise((resolve) => {
    const pick = vscode.window.createQuickPick<T>();
    pick.title = title;
    pick.placeholder = placeholder;
    pick.items = items;
    pick.buttons = buttons;
    let answer: T | 'change' | undefined;
    pick.onDidTriggerButton(() => {
      answer = 'change';
      pick.hide();
    });
    pick.onDidAccept(() => {
      answer = pick.selectedItems[0];
      pick.hide();
    });
    pick.onDidHide(() => {
      pick.dispose();
      resolve(answer);
    });
    pick.show();
  });
}

function askText(title: string, prompt: string, buttons: vscode.QuickInputButton[]): Promise<string | 'change' | undefined> {
  return new Promise((resolve) => {
    const input = vscode.window.createInputBox();
    input.title = title;
    input.prompt = prompt;
    input.placeholder = 'Title';
    input.buttons = buttons;
    let answer: string | 'change' | undefined;
    input.onDidChangeValue((value) => {
      input.validationMessage = value.trim() ? undefined : 'A task needs a title';
    });
    input.onDidTriggerButton(() => {
      answer = 'change';
      input.hide();
    });
    input.onDidAccept(() => {
      if (!input.value.trim()) {
        input.validationMessage = 'A task needs a title';
        return;
      }
      answer = input.value;
      input.hide();
    });
    input.onDidHide(() => {
      input.dispose();
      resolve(answer);
    });
    input.show();
  });
}

// REQ8: the first step names the project the task goes to, with a button to change it where there are several
async function newTask(projects: Projects, given?: unknown): Promise<void> {
  let options = newTaskOptions(given);
  let project = await projects.target(options.project ?? given, 'New task in which project?');
  while (project) {
    const outcome = await newTaskIn(projects, project, options);
    if (outcome !== 'change') return;
    project = await projects.pick('New task in which project?');
    if (!project) return;
    await projects.markUsed(project);
    await projects.need(project);
    // the blueprint and the board were the other project's
    options = {};
  }
}

async function newTaskIn(projects: Projects, project: EidosProject, given: NewTaskOptions): Promise<'change' | void> {
  const backlog = project.index?.snapshot.backlog;
  const several = projects.all.length > 1;
  const title = several ? `New Task in ${project.name}` : 'New Task';
  let buttons = several ? [changeProject] : [];
  if (!backlog) {
    const message = `Eidos: the Backlog plugin is off for ${project.name}, so it has no tasks to add to.`;
    if (!several) {
      void vscode.window.showWarningMessage(message);
      return;
    }
    // with several projects the task can still go to another, as the first step's button offers
    const answer = await vscode.window.showWarningMessage(message, changeProjectAction);
    if (answer === changeProjectAction) return 'change';
    return;
  }
  const settings = backlog.settings;

  let board = given.board ?? project.filter.board ?? null;
  if (settings.boards.length > 1 && !findBoard(settings, board)) {
    const chosen = await askPick(
      settings.boards.map((candidate) => ({ label: candidate.title, description: candidate.name, name: candidate.name })),
      title,
      'The board it goes on',
      buttons,
    );
    if (chosen === 'change') return 'change';
    if (!chosen) return;
    board = chosen.name;
    buttons = [];
  }
  const boardName = findBoard(settings, board)?.name ?? null;

  const blueprint = given.blueprint ? project.index?.blueprint(given.blueprint) : undefined;
  const typed = await askText(title, blueprint ? `A task serving ${blueprint.id} ${blueprint.title}` : 'The new task', buttons);
  if (typed === 'change') return 'change';
  if (!typed) return;

  const types = boardTypes(settings, boardName);
  let type = types[0] ?? 'default';
  if (types.length > 1) {
    const titles = new Map(settings.types.map((candidate) => [candidate.name, candidate.title]));
    const chosen = await askPick(
      types.map((name) => ({ label: titles.get(name) ?? name, description: name === 'default' ? undefined : name, name })),
      title,
      'The kind of task',
      [],
    );
    if (!chosen || chosen === 'change') return;
    type = chosen.name;
  }

  const args = ['backlog', 'add', typed.trim(), '--type', type];
  if (boardName) args.push('--board', boardName);
  if (blueprint) args.push('--for', blueprint.id);
  const task = await project.writeJson(args, readTask);
  if (!task) return;
  await vscode.window.showTextDocument(vscode.Uri.file(path.join(project.root, task.file)), { preview: false });
}

// ── The window's projects: Focus, Switch Workspace, the workspace file ──────

// REQ6: one project, or All projects; from a root's menu, that project
async function focusProject(projects: Projects, given?: unknown): Promise<void> {
  const direct = projectOf(given);
  if (direct) {
    await projects.setFocus(direct);
    return;
  }
  const current = projects.focused;
  const all = { label: 'All projects', description: current === null ? '$(check)' : undefined, project: null as EidosProject | null };
  const each = projects.all.map((project) => ({ label: project.name, description: project === current ? '$(check)' : undefined, project: project as EidosProject | null }));
  const chosen = await vscode.window.showQuickPick([all, ...each], { placeHolder: 'Show which project in Core and Backlog' });
  if (chosen) await projects.setFocus(chosen.project);
}

async function switchWorkspace(projects: Projects): Promise<void> {
  const current = projects.workspaceFile;
  const chosen = await vscode.window.showQuickPick(
    projects.workspaceFiles.map((file) => ({ label: path.basename(file, '.eidos-workspace'), description: current && samePath(current, file) ? '$(check)' : path.dirname(file), file })),
    { placeHolder: 'Show which Eidos workspace' },
  );
  if (chosen) await projects.switchWorkspace(chosen.file);
}

async function chooseFolder(openLabel: string): Promise<string | undefined> {
  const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel });
  return chosen?.[0]?.fsPath;
}

// REQ3, REQ12: a project shown but not listed, one this machine knows, or a folder chosen, added by `eidos workspace add`
async function addProject(projects: Projects, given?: unknown): Promise<void> {
  if (!projects.workspaceFile) {
    const make = 'New Workspace';
    const answer = await vscode.window.showInformationMessage('Eidos: no Eidos workspace file is open here to add a project to.', make);
    if (answer === make) await newWorkspace(projects);
    return;
  }
  const direct = projectOf(given);
  if (direct) {
    await projects.addToWorkspace([direct.root]);
    return;
  }
  const listed = projects.entries.filter((shown) => shown.entry.listed).map((shown) => shown.entry);
  const isListed = (root: string, id: string | null) => listed.some((entry) => (entry.root !== null && samePath(entry.root, root)) || (id !== null && entry.id === id));
  type AddItem = vscode.QuickPickItem & { root?: string };
  const shown: AddItem[] = projects.all.filter((project) => !isListed(project.root, project.id)).map((project) => ({ label: project.name, description: project.root, root: project.root }));
  const known: AddItem[] = projects.knownProjects
    .filter((project) => !project.missing && !isListed(project.root, project.id) && !shown.some((item) => item.root !== undefined && samePath(item.root, project.root)))
    .map((project) => ({ label: project.title, description: project.root, root: project.root }));
  const items: AddItem[] = [...shown];
  if (known.length > 0) items.push({ label: 'on this computer', kind: vscode.QuickPickItemKind.Separator }, ...known);
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(folder-opened) Choose Folder…' });
  const chosen = await vscode.window.showQuickPick(items, { placeHolder: `Add a project to ${projects.workspace?.name ?? 'the workspace'}`, matchOnDescription: true });
  if (!chosen) return;
  const root = chosen.root ?? (await chooseFolder('Add to Workspace'));
  if (root) await projects.addToWorkspace([root]);
}

async function pickListed(projects: Projects, placeHolder: string, keep: (entry: ListedProject) => boolean): Promise<ListedProject | undefined> {
  const listed = projects.entries.map((shown) => shown.entry).filter((entry) => entry.listed && keep(entry));
  if (listed.length === 0) return undefined;
  const chosen = await vscode.window.showQuickPick(
    listed.map((entry) => ({ label: entry.name, description: entry.root ?? 'not on this computer', entry })),
    { placeHolder },
  );
  return chosen?.entry;
}

// Takes a project out of the workspace file; the project itself is not touched (REQ12)
async function removeProject(projects: Projects, given?: unknown): Promise<void> {
  if (!projects.workspaceFile) return;
  const project = projectOf(given);
  const entry = entryOf(given) ?? (project ? projects.entryOf(project) : undefined) ?? (await pickListed(projects, `Remove which project from ${projects.workspace?.name ?? 'the workspace'}`, () => true));
  if (!entry?.listed) return;
  await projects.removeFromWorkspace(entry);
}

// REQ13: points a project of the workspace at its folder on this computer
async function locateFolder(projects: Projects, given?: unknown): Promise<void> {
  if (!projects.workspaceFile) return;
  const entry = entryOf(given) ?? (await pickListed(projects, 'Locate the folder of which project', (candidate) => candidate.state !== 'ready'));
  if (!entry) {
    void vscode.window.showInformationMessage('Eidos: every project of the workspace is where its file says.');
    return;
  }
  const folder = await chooseFolder(`Locate ${entry.name}`);
  if (folder) await projects.locateInWorkspace(entry, folder);
}

// REQ12: a workspace file at the top of an open folder, made from the projects shown
async function newWorkspace(projects: Projects): Promise<void> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file');
  let folder = folders[0];
  if (folders.length > 1) {
    const chosen = await vscode.window.showQuickPick(
      folders.map((candidate) => ({ label: candidate.name, description: candidate.uri.fsPath, candidate })),
      { placeHolder: 'The folder the workspace file goes in' },
    );
    folder = chosen?.candidate;
  }
  if (!folder) return;
  const name = await vscode.window.showInputBox({ title: 'New Eidos Workspace', prompt: 'The workspace’s name', value: folderTitle(folder.uri.fsPath), validateInput: (value) => (value.trim() ? null : 'A workspace needs a name') });
  if (!name?.trim()) return;
  await projects.newWorkspace(folder.uri.fsPath, name);
}

// ── The checklist and the notes ────────────────────────────────────────────

async function activeTask(projects: Projects, file: string | undefined) {
  const target = file ?? vscode.window.activeTextEditor?.document.uri.fsPath;
  const found = target ? projects.entityAt(target) : undefined;
  if (found?.entity.kind !== 'task') {
    void vscode.window.showWarningMessage('Eidos: open a task in the editor first.');
    return undefined;
  }
  return { project: found.project, task: found.entity.task, file: path.join(found.project.root, found.entity.task.file) };
}

async function tick(projects: Projects, given?: { file: string; key: string; n: number }): Promise<void> {
  const found = await activeTask(projects, given?.file);
  if (!found) return;
  let key = given?.key;
  let n = given?.n;
  if (key === undefined || n === undefined) {
    const document = await vscode.workspace.openTextDocument(found.file);
    const open = taskLayout(document.getText(), sectionsOf(found.project, found.task)).checklist.filter((line) => !line.done);
    if (open.length === 0) {
      void vscode.window.showInformationMessage(`Eidos: every checklist line of ${found.task.id} is ticked.`);
      return;
    }
    const chosen = await vscode.window.showQuickPick(
      open.map((line) => ({ label: `#${line.n} ${line.text}`, line })),
      { placeHolder: `Tick a line of ${found.task.id}` },
    );
    if (!chosen) return;
    key = chosen.line.key;
    n = chosen.line.n;
  }
  await found.project.write(['backlog', 'check', found.task.id, String(n), '--in', key], found.file);
}

async function appendNote(projects: Projects, given?: { file: string; key: string }): Promise<void> {
  const found = await activeTask(projects, given?.file);
  if (!found) return;
  const key = given?.key ?? sectionsOf(found.project, found.task).find((section) => section.type === 'text' && /(^|-)notes$/.test(section.key))?.key;
  if (!key) {
    void vscode.window.showWarningMessage(`Eidos: a ${found.task.type || 'default'} task has no notes section to append to.`);
    return;
  }
  const note = await vscode.window.showInputBox({ prompt: `A note for ${found.task.id}, added at the end of its ${key} section`, placeHolder: 'What you learned' });
  if (!note?.trim()) return;
  await found.project.write(['backlog', 'set', found.task.id, '--append', `${key}=${note.trim()}`], found.file);
}

// ── Fixes, Open in Eidos, filters ──────────────────────────────────────────

async function runFix(projects: Projects, file: string, command: string): Promise<void> {
  const project = projects.forFile(file);
  if (!project) return;
  const args = command.split(/\s+/).slice(1);
  const dirty = vscode.workspace.textDocuments.filter((document) => document.isDirty && project.contains(document.uri.fsPath));
  const run = 'Run';
  const unsaved = dirty.length > 0 ? ` ${dirty.length} file(s) in the project have unsaved edits and are saved first.` : '';
  const answer = await vscode.window.showWarningMessage(`Run \`${command}\` in ${project.name}? It may change more files than this one.${unsaved}`, { modal: true }, run);
  if (answer !== run) return;
  for (const document of dirty) {
    if (!(await document.save())) return;
  }
  await project.write(args, null);
}

// The desktop app's link (The Desktop App REQ25, from Eidos MD 0.22): it opens or reuses the project and goes to the
// page; an app older than 0.22 opens the project at its start or not at all, and the extension never asks which it is
async function openInEidos(projects: Projects, file?: string): Promise<void> {
  const target = file ?? vscode.window.activeTextEditor?.document.uri.fsPath;
  const found = target ? projects.entityAt(target) : undefined;
  const project = found?.project ?? (await projects.target(undefined, 'Open which project in Eidos MD?'));
  if (!project) return;
  const link = openLink(project.root, found?.entity ?? null);
  const opened = await openExternalExactly(link);
  if (opened) return;
  const copy = 'Copy Link';
  const answer = await vscode.window.showWarningMessage('Eidos: nothing opened the eidosmd:// link. Opening a project at a page needs Eidos MD 0.22 or later, installed on this machine.', copy);
  if (answer === copy) await vscode.env.clipboard.writeText(link);
}

// The link as written reaches the OS only when the extension host is handed a string: a vscode.Uri is decoded and
// sent on as encodeURI(uri.toString(true)), which turns a `&`, `+`, or `#` in the project's folder into another
// query (VS Code's ExtHostWindow.openUri and OpenerService._resolveExternalUriOpenTarget keep a string unchanged).
// @types/vscode declares only the Uri, so the string goes through this one widened signature.
function openExternalExactly(link: string): Thenable<boolean> {
  const openExternal = vscode.env.openExternal as (target: vscode.Uri | string) => Thenable<boolean>;
  return openExternal(link);
}

async function filterBacklog(projects: Projects, given?: unknown): Promise<void> {
  const project = await projects.target(given);
  const index = project?.index;
  const backlog = index?.snapshot.backlog;
  if (!project || !backlog) return;
  const settings = backlog.settings;
  const filter = project.filter;
  const options: Array<vscode.QuickPickItem & { run: () => Promise<void> | void }> = [];
  if (settings.boards.length > 0) options.push({ label: 'Board', description: filter.board ?? 'all', run: () => choose('Board', settings.boards.map((board) => ({ label: board.title, value: board.name })), (value) => project.setFilter({ board: value })) });
  options.push({ label: 'Milestone', description: filter.milestone ?? 'any', run: () => choose('Milestone', settings.milestones.map((milestone) => ({ label: milestone.name, value: milestone.name })), (value) => project.setFilter({ milestone: value })) });
  options.push({ label: 'Assignee', description: filter.assignee ? `@${filter.assignee}` : 'anyone', run: () => choose('Assignee', index.snapshot.users.map((user) => ({ label: `@${user.alias}`, description: user.name, value: user.alias })), (value) => project.setFilter({ assignee: value })) });
  options.push({ label: 'Assigned to me', description: filter.assignedToMe ? 'on' : 'off', run: () => vscode.commands.executeCommand('eidos.toggleAssignedToMe', project) as Promise<void> });
  options.push({ label: 'Search…', description: filter.search || 'none', run: () => vscode.commands.executeCommand('eidos.searchBacklog', project) as Promise<void> });
  options.push({ label: 'Clear every filter', run: () => project.setFilter({ board: null, milestone: null, assignee: null, assignedToMe: false, type: null, priority: null, search: '' }) });
  const chosen = await vscode.window.showQuickPick(options, { title: projects.all.length > 1 ? `Filter the Backlog of ${project.name}` : undefined, placeHolder: 'Filter the backlog (the board shares these filters)' });
  if (chosen) await chosen.run();
}

async function choose(what: string, values: Array<{ label: string; value: string | null; description?: string }>, apply: (value: string | null) => void): Promise<void> {
  const any: { label: string; value: string | null } = { label: `Any ${what.toLowerCase()}`, value: null };
  const chosen = await vscode.window.showQuickPick([any, ...values], { placeHolder: what });
  if (chosen) apply(chosen.value);
}
