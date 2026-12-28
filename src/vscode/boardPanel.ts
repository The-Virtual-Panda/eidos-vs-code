// The extension's own board (REQ5), in an editor tab: a column per board
// column of the backlog's settings, a card per task, filtered as the Backlog
// view is, and a card dropped on another column set to that column's status
// by `eidos backlog set`. Its header follows the app's three rows: the board
// and its title with New Task, then the search, then the filters. A board shows
// one project, and with several its header changes which, in the same tab, and
// its tab names it; boards of different projects stay open side by side (B-K57 REQ11).
// A board showing keeps its project in use (REQ14), and a board whose project
// leaves the window closes.
import * as vscode from 'vscode';
import path from 'node:path';
import { boardColumns } from '../core/model.ts';
import { boardState } from '../core/board.ts';
import type { BoardState, BoardToExtension } from '../webview/protocol.ts';
import type { EidosProject } from './project.ts';
import type { Projects } from './projects.ts';
import { webviewHtml, webviewOptions } from './webviewHtml.ts';

export class BoardPanel implements vscode.Disposable {
  // every board open, for Open Board to reveal and for the Extension Development Host's checks
  static readonly open = new Set<BoardPanel>();
  private readonly panel: vscode.WebviewPanel;
  private readonly projects: Projects;
  project: EidosProject;
  private readonly disposables: vscode.Disposable[] = [];
  private projectEvents: vscode.Disposable[] = [];
  private busy = false;
  private disposed = false;

  static show(project: EidosProject, projects: Projects, extensionUri: vscode.Uri): BoardPanel {
    const existing = [...BoardPanel.open].find((board) => board.project === project);
    if (existing) {
      existing.panel.reveal();
      return existing;
    }
    const board = new BoardPanel(project, projects, extensionUri);
    BoardPanel.open.add(board);
    return board;
  }

  private constructor(project: EidosProject, projects: Projects, extensionUri: vscode.Uri) {
    this.project = project;
    this.projects = projects;
    const title = this.title();
    this.panel = vscode.window.createWebviewPanel('eidos.board', title, vscode.ViewColumn.Active, { ...webviewOptions(extensionUri), retainContextWhenHidden: true });
    this.panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'board.svg');
    this.panel.webview.html = webviewHtml(this.panel.webview, extensionUri, 'board', title);
    this.panel.webview.onDidReceiveMessage((message: BoardToExtension) => void this.receive(message), null, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    // a project joining or leaving the window changes the header's choices and the tab's name
    projects.onDidChangeProjects(() => this.projectsChanged(), null, this.disposables);
    this.disposables.push(projects.addOnScreen((candidate) => this.panel.visible && candidate === this.project));
    this.panel.onDidChangeViewState(() => projects.screenChanged(), null, this.disposables);
    this.follow(project);
  }

  private projectsChanged(): void {
    if (!this.projects.all.includes(this.project)) {
      this.dispose();
      return;
    }
    this.post();
  }

  private title(): string {
    return this.projects.all.length > 1 ? `Board · ${this.project.name}` : 'Board';
  }

  private follow(project: EidosProject): void {
    for (const disposable of this.projectEvents) disposable.dispose();
    this.project = project;
    this.projectEvents = [project.onDidChange(() => this.post()), project.onDidFilter(() => this.post())];
  }

  // Shows another project in the same tab, read first if it was not
  async showProject(project: EidosProject): Promise<void> {
    if (project === this.project) return;
    this.follow(project);
    this.post();
    this.projects.screenChanged();
    await this.projects.markUsed(project);
    await this.projects.need(project);
    this.post();
  }

  private state(): BoardState {
    const state = boardState({ project: this.project.name, index: this.project.index, failure: this.project.failure, filter: this.project.filter, busy: this.busy, now: new Date() });
    const choices = this.projects.all.length > 1 ? this.projects.all.map((project) => ({ value: project.root, label: project.name })) : [];
    return { ...state, projects: choices, projectRoot: this.project.root };
  }

  private post(): void {
    this.panel.title = this.title();
    void this.panel.webview.postMessage(this.state());
  }

  // Each message the webview sends, handled as the person's action
  async receive(message: BoardToExtension): Promise<void> {
    if (message.type === 'ready' || message.type === 'refresh') {
      if (message.type === 'refresh') await this.project.read();
      this.post();
      return;
    }
    if (message.type === 'project') {
      const project = this.projects.all.find((candidate) => candidate.root === message.root);
      if (project) await this.showProject(project);
      return;
    }
    if (message.type === 'open') {
      const task = this.project.index?.task(message.id);
      if (task) await vscode.window.showTextDocument(vscode.Uri.file(path.join(this.project.root, task.file)), { viewColumn: vscode.ViewColumn.Beside, preview: true });
      return;
    }
    if (message.type === 'newTask') {
      await vscode.commands.executeCommand('eidos.newTask', { project: this.project, board: this.state().board });
      return;
    }
    if (message.type === 'search') {
      this.project.setFilter({ search: message.text });
      return;
    }
    if (message.type === 'filter') {
      this.project.setFilter({ [message.name]: message.value });
      return;
    }
    if (message.type === 'assignedToMe') {
      this.project.setFilter({ assignedToMe: message.value });
      return;
    }
    if (message.type === 'move') await this.move(message.id, message.column);
  }

  // A column showing several statuses takes the card in its first; a card already in one of them stays as it is
  private async move(id: string, columnName: string): Promise<void> {
    const project = this.project;
    const index = project.index;
    const task = index?.task(id);
    const settings = index?.snapshot.backlog?.settings;
    if (!task || !settings || !index) return;
    const column = boardColumns(settings, this.state().board).find((candidate) => candidate.name === columnName);
    const status = column?.statuses[0];
    if (!column || !status || column.statuses.includes(task.status)) {
      this.post();
      return;
    }
    this.busy = true;
    this.post();
    try {
      await project.write(['backlog', 'set', task.id, '--status', status], index.absolute(task.file));
    } finally {
      this.busy = false;
      this.post();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    BoardPanel.open.delete(this);
    for (const disposable of this.projectEvents) disposable.dispose();
    for (const disposable of this.disposables) disposable.dispose();
    this.panel.dispose();
  }
}
