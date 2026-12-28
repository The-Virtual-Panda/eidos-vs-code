// The Eidos extension: turns on in a window holding an Eidos project or an
// Eidos workspace file (REQ1), finds the installed eidos it runs (REQ14, REQ21),
// offering to install or update it, and registers the views, the board, the
// editor features, and the commands, all on the CLI's --json. The projects it
// shows, and when each is read, are the Projects' (B-K57).
import * as vscode from 'vscode';
import { EidosCli } from './core/cli.ts';
import { Notices } from './vscode/notices.ts';
import { registerSetup } from './vscode/setup.ts';
import { Projects } from './vscode/projects.ts';
import { BacklogTree, CoreTree } from './vscode/trees.ts';
import type { TreeNode } from './vscode/trees.ts';
import { PropertiesView } from './vscode/propertiesView.ts';
import { IdLinks, Problems, TaskLenses } from './vscode/editorFeatures.ts';
import { registerCommands, searchProjects } from './vscode/commands.ts';
import { BoardPanel } from './vscode/boardPanel.ts';

// Where an id may be written: code, a comment, a commit message (REQ10)
const anywhere: vscode.DocumentSelector = [{ scheme: 'file' }, { scheme: 'untitled' }, { scheme: 'vscode-scm' }, { scheme: 'git' }];

// What the Extension Development Host's tests (test/host) are handed, and no one else
export interface TestApi {
  projects: Projects;
  core: CoreTree;
  backlog: BacklogTree;
  coreView: vscode.TreeView<TreeNode>;
  boards: typeof BoardPanel.open;
  search: typeof searchProjects;
}

export async function activate(context: vscode.ExtensionContext): Promise<TestApi | undefined> {
  const started = Date.now();
  const notices = new Notices();
  context.subscriptions.push(notices);

  const cli = new EidosCli(notices, readMinimumVersion(context.extension.packageJSON));
  const projects = new Projects(cli, notices, context.workspaceState);
  context.subscriptions.push(projects);
  const setup = registerSetup(cli, projects, notices);
  context.subscriptions.push(setup);

  const core = new CoreTree(projects);
  const backlog = new BacklogTree(projects);
  const coreView = vscode.window.createTreeView<TreeNode>('eidos.core', { treeDataProvider: core });
  const backlogView = vscode.window.createTreeView<TreeNode>('eidos.backlog', { treeDataProvider: backlog });
  context.subscriptions.push(core.attach(coreView), backlog.attach(backlogView));
  const properties = new PropertiesView(projects, context.extensionUri);
  const problems = new Problems(projects);
  const links = new IdLinks(projects);
  context.subscriptions.push(
    coreView,
    backlogView,
    vscode.window.registerWebviewViewProvider(PropertiesView.id, properties, { webviewOptions: { retainContextWhenHidden: true } }),
    properties,
    problems,
    vscode.languages.registerCodeLensProvider({ scheme: 'file', language: 'markdown' }, new TaskLenses(projects)),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, problems, { providedCodeActionKinds: Problems.kinds }),
    vscode.languages.registerHoverProvider(anywhere, links),
    vscode.languages.registerDefinitionProvider(anywhere, links),
    ...registerCommands({ projects, notices, cli, extensionUri: context.extensionUri }),
  );

  // B-K57 REQ3, REQ7: the file opened is its project's, read if it was not, joined if the views did not list it, and
  // its item selected in the view showing it
  const follow = async (editor: vscode.TextEditor | undefined) => {
    const uri = editor?.document.uri;
    if (uri?.scheme !== 'file') return;
    const project = await projects.openedFile(uri.fsPath);
    if (!project || vscode.window.activeTextEditor?.document.uri.fsPath !== uri.fsPath) return;
    const entity = project.index?.atFile(uri.fsPath);
    if (!entity) return;
    await Promise.all([core.reveal(project, entity), backlog.reveal(project, entity)]);
  };
  const markers = vscode.workspace.createFileSystemWatcher('**/.eidos/Framework.{yaml,yml,json}', false, true, false);
  context.subscriptions.push(
    markers,
    markers.onDidCreate(() => projects.rediscoverSoon()),
    markers.onDidDelete(() => projects.rediscoverSoon()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => projects.rediscoverSoon(0)),
    vscode.window.onDidChangeActiveTextEditor((editor) => void follow(editor)),
    // REQ14: a project with a file in a visible editor is in use
    vscode.window.onDidChangeVisibleTextEditors(() => projects.screenChanged()),
    coreView.onDidChangeVisibility(() => void follow(vscode.window.activeTextEditor)),
    backlogView.onDidChangeVisibility(() => void follow(vscode.window.activeTextEditor)),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (!event.affectsConfiguration('eidos.path')) return;
      await setup.locate();
    }),
  );

  // the eidos first, which reads the Eidos workspace and finds the projects
  await setup.locate();
  void follow(vscode.window.activeTextEditor);
  notices.log(`ready in ${Date.now() - started} ms: ${projects.all.map((project) => project.root).join(', ') || 'no Eidos project'} on eidos ${cli.binary?.version ?? cli.status} (${cli.binary?.path ?? '-'})`);
  if (context.extensionMode === vscode.ExtensionMode.Test) return { projects, core, backlog, coreView, boards: BoardPanel.open, search: searchProjects };
  return undefined;
}

// The oldest eidos this release reads, the one package.json names (eidos.minimum)
function readMinimumVersion(packageJson: unknown): string {
  if (typeof packageJson === 'object' && packageJson !== null && 'eidos' in packageJson) {
    const eidos = packageJson.eidos;
    if (typeof eidos === 'object' && eidos !== null && 'minimum' in eidos && typeof eidos.minimum === 'string') return eidos.minimum;
  }
  throw new Error('package.json names no eidos.minimum');
}

export function deactivate(): void {}
