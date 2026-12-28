// The Core and Backlog views (REQ2): each collection's blueprints by category,
// and the tasks grouped by status in board order under the shared filters.
// With several projects each has a root of its own, under its name and look;
// with one, or one focused, its contents show with no root (B-K57 REQ5, REQ6).
// A project is read once its root opens, and is in use while its root stays open
// in a view that shows (REQ14). A root always starts closed: VS Code keeps what
// the person opened, and a reveal opens the one it needs. The item of the file open
// in the editor is selected while the view shows (REQ7). An item opens its file
// in VS Code's own markdown editor (REQ3).
import * as vscode from 'vscode';
import path from 'node:path';
import { coreOutline, filterTasks, findBoard, groupByStatus, statusColor } from '../core/model.ts';
import type { CoreCategory, Entity } from '../core/model.ts';
import type { Blueprint, Task } from '../core/shapes.ts';
import { treeLook } from '../core/look.ts';
import type { ListedProject } from '../core/workspace.ts';
import type { EidosProject } from './project.ts';
import type { Projects, Shown } from './projects.ts';

interface Keyed {
  key: string;
  parent?: Node;
}

type ProjectNode = Keyed & { kind: 'project'; entry: ListedProject; project: EidosProject | null };
type MessageNode = Keyed & { kind: 'message'; text: string; tooltip?: string };

type Node =
  | ProjectNode
  | MessageNode
  | (Keyed & { kind: 'doc'; project: EidosProject; title: string; file: string })
  | (Keyed & { kind: 'collection' | 'category'; project: EidosProject; name: string; count: number | null; category: CoreCategory })
  | (Keyed & { kind: 'blueprint'; project: EidosProject; blueprint: Blueprint })
  | (Keyed & { kind: 'filters'; project: EidosProject; text: string })
  | (Keyed & { kind: 'status'; project: EidosProject; status: string; tasks: Task[] })
  | (Keyed & { kind: 'task'; project: EidosProject; task: Task });

function openCommand(file: string): vscode.Command {
  return { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(file)] };
}

// The words a project's root carries after its name: where it is, or why it shows nothing (REQ13, REQ15)
function stateWords(entry: ListedProject, project: EidosProject | null): string {
  if (entry.state === 'missing') return 'not on this computer';
  if (project?.failure) return 'cannot be read';
  if (entry.state === 'elsewhere') return 'moved';
  return '';
}

// Each project's root, its menu, and the item every view caches: the same object for the same item, so a reveal finds it
abstract class ProjectTree implements vscode.TreeDataProvider<Node> {
  protected readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  protected readonly projects: Projects;
  private readonly nodes = new Map<string, Node>();
  private view: vscode.TreeView<Node> | undefined;
  // the projects whose root is open in this view; VS Code asks a cached root for its items only the first time it opens
  private readonly expanded = new Set<EidosProject>();
  protected abstract readonly prefix: string;

  constructor(projects: Projects) {
    this.projects = projects;
    projects.onDidChangeProjects(() => this.redraw());
    projects.onDidChangeProject(() => this.changed.fire(undefined));
  }

  attach(view: vscode.TreeView<Node>): vscode.Disposable {
    this.view = view;
    this.describe();
    return vscode.Disposable.from(
      this.projects.addOnScreen((project) => this.showing(project)),
      view.onDidExpandElement(({ element }) => this.opened(element, true)),
      view.onDidCollapseElement(({ element }) => this.opened(element, false)),
      view.onDidChangeVisibility(() => this.projects.screenChanged()),
    );
  }

  // Whether the view shows the project's items now: its root open while the view shows
  showing(project: EidosProject): boolean {
    if (!this.view?.visible) return false;
    return this.expanded.has(project) && this.projects.all.includes(project);
  }

  private opened(node: Node, open: boolean): void {
    if (node.kind !== 'project' || !node.project) return;
    if (open) this.expanded.add(node.project);
    else this.expanded.delete(node.project);
    this.projects.screenChanged();
  }

  private redraw(): void {
    this.describe();
    this.changed.fire(undefined);
  }

  // The view's title names what it shows (REQ6)
  private describe(): void {
    if (this.view) this.view.description = this.projects.scopeLabel() || undefined;
  }

  protected node<T extends Node>(fresh: T): T {
    const held = this.nodes.get(fresh.key);
    if (held && held.kind === fresh.kind) {
      Object.assign(held, fresh);
      return held as T;
    }
    this.nodes.set(fresh.key, fresh);
    return fresh;
  }

  getParent(node: Node): Node | undefined {
    return node.parent;
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      // empty, so the view's welcome says how to get an eidos (package.json viewsWelcome)
      if (this.projects.cli.status !== 'ready') return [];
      const shown = this.projects.shownEntries();
      const alone = shown.length === 1 ? shown[0] : undefined;
      if (alone?.project) return this.contents(alone.project, undefined);
      return shown.map((each) => this.rootOf(each));
    }
    if (node.kind === 'project') {
      if (!node.project) return [];
      // asked for its items, the root is open, also when VS Code reopens it from the last session
      if (!this.expanded.has(node.project)) {
        this.expanded.add(node.project);
        this.projects.screenChanged();
      }
      return this.contents(node.project, node);
    }
    return this.childrenOf(node);
  }

  private rootOf(shown: Shown): ProjectNode {
    const key = shown.project ? `${this.prefix}project:${shown.project.root}` : `${this.prefix}missing:${shown.entry.id ?? shown.entry.name}`;
    return this.node<ProjectNode>({ key, kind: 'project', entry: shown.entry, project: shown.project });
  }

  // A project's own items, read if they need it; a line says why while there are none. A project that failed is not
  // reread on each redraw: it needs a read again only once it changes.
  private contents(project: EidosProject, parent: ProjectNode | undefined): Node[] {
    if (project.needsRead) void this.projects.need(project);
    if (!project.index) {
      if (project.failure) return [this.message(project, parent, 'This project could not be opened', project.failure)];
      return [this.message(project, parent, 'Reading the project…')];
    }
    return this.projectChildren(project, parent);
  }

  protected message(project: EidosProject, parent: Node | undefined, text: string, tooltip?: string): MessageNode {
    return this.node<MessageNode>({ key: `${this.prefix}message:${project.root}:${text}`, kind: 'message', text, tooltip, parent });
  }

  protected abstract projectChildren(project: EidosProject, parent: ProjectNode | undefined): Node[];
  protected abstract childrenOf(node: Node): Node[];
  protected abstract itemOf(node: Node): vscode.TreeItem;

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'message') {
      const item = new vscode.TreeItem(node.text);
      item.tooltip = node.tooltip;
      item.iconPath = new vscode.ThemeIcon('info');
      item.id = node.key;
      return item;
    }
    if (node.kind === 'project') return this.projectItem(node);
    return this.itemOf(node);
  }

  private projectItem(node: ProjectNode): vscode.TreeItem {
    const { entry, project } = node;
    let state = vscode.TreeItemCollapsibleState.None;
    if (project) state = vscode.TreeItemCollapsibleState.Collapsed;
    const item = new vscode.TreeItem(entry.name, state);
    item.id = node.key;
    const words = stateWords(entry, project);
    if (words) item.description = words;
    const look = treeLook(project?.look ?? null);
    if (project?.failure) item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    else item.iconPath = new vscode.ThemeIcon(look.icon, new vscode.ThemeColor(look.color ?? 'eidos.accent'));
    item.tooltip = project?.failure ?? project?.root ?? entry.name;
    item.contextValue = this.projectContext(entry);
    return item;
  }

  // What a root's menu offers: Remove from Workspace and Locate Folder on a project the workspace lists, Add to Workspace on one it does not
  private projectContext(entry: ListedProject): string {
    if (entry.state === 'missing') return 'project:missing';
    if (entry.listed && entry.state === 'elsewhere') return 'project:moved';
    if (entry.listed) return 'project:listed';
    if (this.projects.workspace) return 'project:unlisted';
    return 'project:alone';
  }

  // REQ7: the item of an open blueprint or task, selected while the view shows, the keyboard left in the editor
  async reveal(project: EidosProject, entity: Entity): Promise<void> {
    if (!this.view?.visible || !project.index) return;
    if (!this.projects.shownProjects().includes(project)) return;
    const node = this.find(project, entity);
    if (!node) return;
    try {
      await this.view.reveal(node, { select: true, focus: false, expand: false });
    } catch {
      // the item went away as the view redrew; the next file opened selects again
    }
  }

  protected abstract find(project: EidosProject, entity: Entity): Node | undefined;

  // The project's items as the view draws them, from its root or from the top when it shows alone
  protected top(project: EidosProject): Node[] {
    const shown = this.projects.shownEntries();
    if (shown.length === 1) return this.getChildren(undefined);
    const own = shown.find((each) => each.project === project);
    if (!own) return [];
    return this.getChildren(this.rootOf(own));
  }
}

export class CoreTree extends ProjectTree {
  protected readonly prefix = '';

  protected projectChildren(project: EidosProject, parent: ProjectNode | undefined): Node[] {
    const index = project.index;
    if (!index) return [];
    const outline = coreOutline(index.snapshot);
    const docs: Node[] = outline.docs.map((doc) => this.node({ key: `doc:${doc.file}`, kind: 'doc', project, title: doc.title, file: doc.file, parent }));
    const collections: Node[] = outline.collections.map((collection) =>
      this.node({
        key: `collection:${project.root}:${collection.name}`,
        kind: 'collection',
        project,
        name: collection.name,
        count: collection.count,
        category: { name: collection.name, categories: collection.categories, blueprints: collection.blueprints },
        parent,
      }),
    );
    return [...docs, ...collections];
  }

  protected childrenOf(node: Node): Node[] {
    if (node.kind !== 'collection' && node.kind !== 'category') return [];
    const categories: Node[] = node.category.categories.map((category) =>
      this.node({ key: `category:${node.key}/${category.name}`, kind: 'category', project: node.project, name: category.name, count: null, category, parent: node }),
    );
    const blueprints: Node[] = node.category.blueprints.map((blueprint) => this.node({ key: `blueprint:${node.project.root}:${blueprint.id}`, kind: 'blueprint', project: node.project, blueprint, parent: node }));
    return [...categories, ...blueprints];
  }

  protected find(project: EidosProject, entity: Entity): Node | undefined {
    if (entity.kind !== 'blueprint') return undefined;
    const blueprint = entity.blueprint;
    let node = this.top(project).find((candidate) => candidate.kind === 'collection' && candidate.name === blueprint.collection);
    for (const group of (blueprint.group ?? '').split('/').filter((part) => part.length > 0)) {
      if (!node) return undefined;
      node = this.getChildren(node).find((candidate) => candidate.kind === 'category' && candidate.name === group);
    }
    if (!node) return undefined;
    return this.getChildren(node).find((candidate) => candidate.kind === 'blueprint' && candidate.blueprint.id === blueprint.id);
  }

  protected itemOf(node: Node): vscode.TreeItem {
    if (node.kind === 'doc') {
      const item = new vscode.TreeItem(node.title, vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon('book');
      item.resourceUri = vscode.Uri.file(node.file);
      item.command = openCommand(node.file);
      item.id = node.key;
      return item;
    }
    if (node.kind === 'collection' || node.kind === 'category') {
      const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Collapsed);
      if (node.count !== null) item.description = String(node.count);
      item.iconPath = vscode.ThemeIcon.Folder;
      item.id = node.key;
      return item;
    }
    if (node.kind !== 'blueprint') return new vscode.TreeItem('');
    const blueprint = node.blueprint;
    const file = path.join(node.project.root, blueprint.path);
    const item = new vscode.TreeItem(blueprint.title, vscode.TreeItemCollapsibleState.None);
    item.description = blueprint.id;
    item.tooltip = new vscode.MarkdownString(`**${blueprint.id}** ${escape(blueprint.title)}\n\n${escape(blueprint.summary ?? '')}`);
    item.iconPath = new vscode.ThemeIcon('file-text');
    item.resourceUri = vscode.Uri.file(file);
    item.command = openCommand(file);
    item.contextValue = 'blueprint';
    item.id = node.key;
    return item;
  }
}

export class BacklogTree extends ProjectTree {
  protected readonly prefix = 'backlog-';

  constructor(projects: Projects) {
    super(projects);
    projects.onDidFilterProject(() => this.changed.fire(undefined));
  }

  protected projectChildren(project: EidosProject, parent: ProjectNode | undefined): Node[] {
    const index = project.index;
    if (!index) return [];
    const backlog = index.snapshot.backlog;
    if (!backlog) return [this.message(project, parent, 'The Backlog plugin is off for this project', 'Turn it on with `eidos plugin enable backlog`, or in Eidos MD.')];
    const settings = backlog.settings;
    const tasks = filterTasks(settings, backlog.tasks, project.filter, index.snapshot.me);
    const nodes: Node[] = [];
    const filterText = describeFilter(project);
    if (filterText) nodes.push(this.node({ key: `filters:${project.root}`, kind: 'filters', project, text: filterText, parent }));
    for (const group of groupByStatus(settings, tasks, findBoard(settings, project.filter.board)?.name ?? null)) {
      nodes.push(this.node({ key: `status:${project.root}:${group.status}`, kind: 'status', project, status: group.status, tasks: group.tasks, parent }));
    }
    return nodes;
  }

  protected childrenOf(node: Node): Node[] {
    if (node.kind !== 'status') return [];
    return node.tasks.map((task) => this.node({ key: `task:${node.project.root}:${task.id}`, kind: 'task', project: node.project, task, parent: node }));
  }

  protected find(project: EidosProject, entity: Entity): Node | undefined {
    if (entity.kind !== 'task') return undefined;
    const id = entity.task.id;
    const group = this.top(project).find((candidate) => candidate.kind === 'status' && candidate.tasks.some((task) => task.id === id));
    if (!group) return undefined;
    return this.getChildren(group).find((candidate) => candidate.kind === 'task' && candidate.task.id === id);
  }

  protected itemOf(node: Node): vscode.TreeItem {
    if (node.kind === 'filters') {
      const item = new vscode.TreeItem(node.text);
      item.iconPath = new vscode.ThemeIcon('filter');
      item.tooltip = 'Change the filters, or clear them from the view’s menu';
      item.command = { command: 'eidos.filterBacklog', title: 'Filter Backlog', arguments: [node.project] };
      item.contextValue = 'filters';
      item.id = node.key;
      return item;
    }
    if (node.kind === 'status') {
      const settings = node.project.index?.snapshot.backlog?.settings;
      const open = settings?.status_categories[node.status] !== 'done';
      const state = open && node.tasks.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
      const item = new vscode.TreeItem(node.status, node.tasks.length > 0 ? state : vscode.TreeItemCollapsibleState.None);
      item.description = String(node.tasks.length);
      if (settings) item.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(statusColor(settings, node.status)));
      item.id = node.key;
      return item;
    }
    if (node.kind !== 'task') return new vscode.TreeItem('');
    const task = node.task;
    const file = path.join(node.project.root, task.file);
    const item = new vscode.TreeItem(task.title, vscode.TreeItemCollapsibleState.None);
    item.description = task.id;
    const assignees = task.assignee.map((alias) => `@${alias}`).join(' ');
    item.tooltip = new vscode.MarkdownString([`**${task.id}** ${escape(task.title)}`, [task.status, task.priority, assignees].filter((part) => part).join(' · ')].join('\n\n'));
    item.iconPath = new vscode.ThemeIcon(task.parent ? 'list-tree' : 'tasklist');
    item.resourceUri = vscode.Uri.file(file);
    item.command = openCommand(file);
    item.contextValue = 'task';
    item.id = node.key;
    return item;
  }
}

export function describeFilter(project: EidosProject): string {
  const filter = project.filter;
  const parts: string[] = [];
  if (filter.assignedToMe) parts.push('Assigned to me');
  if (filter.board) parts.push(`Board: ${filter.board}`);
  if (filter.milestone !== null) parts.push(`Milestone: ${filter.milestone}`);
  if (filter.assignee) parts.push(`@${filter.assignee}`);
  if (filter.type) parts.push(`Type: ${filter.type}`);
  if (filter.priority) parts.push(`Priority: ${filter.priority}`);
  if (filter.search) parts.push(`“${filter.search}”`);
  return parts.join(' · ');
}

function escape(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}

export type { Node as TreeNode };
