// The checks of an Eidos workspace (B-K57), run inside the Extension Development Host on the folder
// `node test/host/run.mjs --workspace` made: Reelhouse.eidos-workspace listing Beta, Alpha (copies of one project, so
// every id is in both), and Delta (not on this computer), beside Gamma (not listed), a seeds folder, and
// Studio.eidos-workspace (Alpha alone).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

const home = process.env.EIDOS_TEST_PROJECT;
const results = [];

async function check(name, run) {
  const started = Date.now();
  try {
    await run();
    results.push(`✓ ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    results.push(`✗ ${name}: ${error && error.stack ? error.stack : error}`);
  }
}

async function until(what, test, timeout = 15000) {
  const started = Date.now();
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// The checks write (a workspace file, scratch files), so they run only inside run.mjs's scratch folder
function assertScratch(folder) {
  const temp = fs.realpathSync(os.tmpdir());
  const relative = path.relative(temp, fs.realpathSync(folder));
  const first = relative.split(path.sep)[0] ?? '';
  if (relative.startsWith('..') || path.isAbsolute(relative) || !first.startsWith('eidos-host-') || !relative.includes(path.sep)) {
    throw new Error(`refusing to run the checks on ${folder}: they write, and run only inside a scratch folder in ${temp}/eidos-host-*`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const showCore = () => vscode.commands.executeCommand('eidos.core.focus');
// the Explorer in the side bar, so the Eidos views no longer show
const hideViews = () => vscode.commands.executeCommand('workbench.view.explorer');
const Collapsed = vscode.TreeItemCollapsibleState.Collapsed;

const hoverText = (hovers) => hovers.flatMap((hover) => hover.contents.map((content) => (typeof content === 'string' ? content : content.value))).join('\n');

exports.run = async function run() {
  assert.ok(home, 'EIDOS_TEST_PROJECT names the scratch folder');
  assertScratch(home);
  for (const folder of vscode.workspace.workspaceFolders ?? []) assertScratch(folder.uri.fsPath);
  const extension = vscode.extensions.all.find((candidate) => candidate.packageJSON.name === 'eidos');
  const api = await extension.activate();
  const { projects, core, coreView } = api;
  await until('the Eidos workspace read', () => projects.workspace && projects.entries.length >= 3);
  for (const project of projects.all) assertScratch(project.root);
  const byName = (name) => projects.all.find((project) => project.name === name);
  const alpha = byName('Alpha Streaming');
  const beta = byName('Beta Streaming');

  await check('REQ1, REQ13: the workspace file names the projects, in its order and by its names, one not on this computer among them', async () => {
    assert.deepEqual(
      projects.entries.map((shown) => [shown.entry.name, shown.entry.state, shown.entry.listed]),
      [
        ['Beta Streaming', 'ready', true],
        ['Alpha Streaming', 'ready', true],
        ['Delta Streaming', 'missing', true],
      ],
    );
    assert.equal(projects.scopeLabel(), 'All projects');
    const roots = core.getChildren(undefined);
    assert.deepEqual(roots.map((node) => node.kind), ['project', 'project', 'project']);
    const delta = core.getTreeItem(roots[2]);
    assert.equal(delta.description, 'not on this computer');
    assert.equal(delta.contextValue, 'project:missing');
  });

  await check('REQ2: the unlisted project and the seeds are not shown until a file of one is opened', async () => {
    const roots = projects.all.map((project) => path.relative(home, project.root));
    assert.deepEqual(roots.sort(), ['alpha', 'beta']);
  });

  await check('REQ14: no project is read as needed until it is; the rest are read in the background, one at a time', async () => {
    assert.equal(projects.readLog.filter((read) => read.why === 'need').length, 0, JSON.stringify(projects.readLog));
    assert.equal(projects.queue.inUse(alpha), false);
    assert.equal(projects.queue.inUse(beta), false);
  });

  await check('REQ14: once the window is quiet a project is read in the background, and its ids hover', async () => {
    await until('beta read in the background', () => beta.index);
    assert.equal(projects.queue.inUse(beta), false);
    assert.deepEqual(projects.readLog.map((read) => read.why), ['background'], 'one at a time, the first in the order');
    const id = beta.index.snapshot.blueprints.find((candidate) => /^B-[0-9A-Z]{3,12}$/.test(candidate.id)).id;
    const file = path.join(home, 'background-ids.ts');
    fs.writeFileSync(file, `// ${id}\n`);
    const document = await vscode.workspace.openTextDocument(file);
    const hover = hoverText(await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, new vscode.Position(0, 5)));
    assert.ok(hover.includes('Beta Streaming'), hover);
  });

  await check('REQ6: Focus Project narrows Core to one project with no root above it, kept for the window', async () => {
    await vscode.commands.executeCommand('eidos.focusProject', alpha);
    assert.equal(projects.focused, alpha);
    assert.equal(projects.scopeLabel(), 'Alpha Streaming');
    await until('alpha read', () => alpha.index);
    const top = core.getChildren(undefined);
    assert.ok(top.length > 0 && top.every((node) => node.kind === 'doc' || node.kind === 'collection'), top.map((node) => node.kind).join(', '));
    assert.ok(projects.readLog.some((read) => read.root === alpha.root && read.why === 'need'));
    // the other project was not read for this need
    assert.ok(projects.readLog.filter((read) => read.root === beta.root).every((read) => read.why === 'background'));
    assert.equal(projects.queue.inUse(beta), false);
    await projects.setFocus(null);
    assert.equal(projects.focused, null);
    assert.equal(core.getChildren(undefined).length, 3);
  });

  await check('REQ5, REQ14: opening a root reads its project, which is in use while the view shows it', async () => {
    await showCore();
    await until('Core showing', () => coreView.visible);
    const root = core.getChildren(undefined).find((node) => node.project === beta);
    assert.equal(core.getTreeItem(root).collapsibleState, Collapsed);
    await coreView.reveal(root, { expand: true, select: false, focus: false });
    await until('beta read', () => beta.index);
    await until('beta in use', () => projects.inUse(beta));
    assert.equal(projects.inUse(alpha), false);
    await hideViews();
    await until('beta out of use once Core is hidden', () => !projects.inUse(beta));
  });

  const blueprint = alpha.index.snapshot.blueprints.find((candidate) => /^B-[0-9A-Z]{3,12}$/.test(candidate.id));

  await check("REQ10: an id is the file's own project's first, and where neither file's project has it, each project's", async () => {
    const own = path.join(alpha.root, 'scratch-ids.ts');
    fs.writeFileSync(own, `// serves ${blueprint.id}\n`);
    const ownDocument = await vscode.workspace.openTextDocument(own);
    const at = new vscode.Position(0, ownDocument.lineAt(0).text.indexOf(blueprint.id) + 2);
    const ownHover = hoverText(await vscode.commands.executeCommand('vscode.executeHoverProvider', ownDocument.uri, at));
    assert.ok(ownHover.includes(blueprint.title.slice(0, 12)), ownHover);
    assert.ok(!ownHover.includes('Beta Streaming'), ownHover);
    const ownTargets = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', ownDocument.uri, at);
    assert.equal(ownTargets.length, 1);
    assert.equal(fs.realpathSync((ownTargets[0].targetUri ?? ownTargets[0].uri).fsPath), fs.realpathSync(path.join(alpha.root, blueprint.path)));

    const outside = path.join(home, 'notes.ts');
    fs.writeFileSync(outside, `// ${blueprint.id}\n`);
    const document = await vscode.workspace.openTextDocument(outside);
    const where = new vscode.Position(0, document.lineAt(0).text.indexOf(blueprint.id) + 2);
    const hover = hoverText(await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, where));
    assert.ok(hover.includes('Alpha Streaming') && hover.includes('Beta Streaming'), hover);
    const targets = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', document.uri, where);
    const files = targets.map((target) => fs.realpathSync((target.targetUri ?? target.uri).fsPath)).sort();
    assert.deepEqual(files, [path.join(alpha.root, blueprint.path), path.join(beta.root, blueprint.path)].map((file) => fs.realpathSync(file)).sort());
  });

  const word = blueprint.title.split(/\s+/).find((candidate) => candidate.length > 3) ?? blueprint.title;

  await check('REQ9: Go to searches every project with its own, and a name and a colon searches one', async () => {
    const every = await api.search(projects, 'blueprints', word);
    assert.deepEqual(every.map((result) => result.project.name), ['Beta Streaming', 'Alpha Streaming']);
    assert.ok(every.every((result) => result.blueprints.some((found) => found.id === blueprint.id)), `${word} finds ${blueprint.id} in each`);
    const one = await api.search(projects, 'blueprints', `alpha: ${word}`);
    assert.deepEqual(one.map((result) => result.project.name), ['Alpha Streaming']);
    assert.ok(one[0].blueprints.some((found) => found.id === blueprint.id));
    await projects.setFocus(beta);
    const focused = await api.search(projects, 'tasks', '');
    assert.deepEqual(focused.map((result) => result.project.name), ['Beta Streaming']);
    assert.ok(focused[0].tasks.length > 0);
    await projects.setFocus(null);
  });

  await check('REQ14, REQ5: after searching every project none is in use, and every root is still closed', async () => {
    await api.search(projects, 'blueprints', word);
    await api.search(projects, 'tasks', word);
    assert.equal(projects.inUse(alpha), false);
    assert.equal(projects.inUse(beta), false);
    await showCore();
    await until('Core showing', () => coreView.visible);
    for (const root of core.getChildren(undefined).filter((node) => node.project)) {
      assert.equal(core.getTreeItem(root).collapsibleState, Collapsed, root.entry.name);
    }
    await hideViews();
    await until('Core hidden', () => !coreView.visible);
  });

  const betaFile = path.join(beta.root, blueprint.path);
  const readsOf = (project) => projects.readLog.filter((read) => read.root === project.root).length;

  await check('REQ14: a change to a project out of use is not read until it is needed, then is', async () => {
    assert.equal(projects.inUse(beta), false);
    const before = readsOf(beta);
    fs.appendFileSync(betaFile, '\nA line written while nobody looked.\n');
    await until('the change marked', () => beta.needsRead);
    await sleep(1500);
    assert.equal(readsOf(beta), before, 'not read while out of use');
    await projects.need(beta);
    assert.equal(readsOf(beta), before + 1);
    assert.equal(projects.readLog.at(-1).why, 'need');
    assert.equal(beta.needsRead, false);
    assert.equal(projects.inUse(beta), false, 'being needed does not put it in use');
  });

  await check('REQ14: a project that changed while out of use is read and checked when it is back on screen', async () => {
    const before = readsOf(beta);
    fs.appendFileSync(betaFile, '\nAnother line.\n');
    await until('the change marked', () => beta.needsRead);
    assert.equal(beta.checkStale, true);
    // its root is still open in Core, so showing Core puts it back on screen
    await showCore();
    await until('beta in use', () => projects.inUse(beta));
    await until('beta read and checked', () => !beta.needsRead && !beta.checkStale, 20000);
    assert.equal(readsOf(beta), before + 1);
    await hideViews();
  });

  await check("REQ7: opening a blueprint's file selects its item in Core", async () => {
    await showCore();
    await until('Core showing', () => coreView.visible);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(path.join(alpha.root, blueprint.path)));
    await until('the blueprint selected', () => coreView.selection.some((node) => node.kind === 'blueprint' && node.project === alpha && node.blueprint.id === blueprint.id));
    assert.equal(projects.inUse(alpha), true, 'a file in a visible editor');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await hideViews();
    await until('alpha out of use', () => !projects.inUse(alpha));
  });

  await check('REQ11: the board changes its project in the same tab, and boards of two projects stay open together', async () => {
    await vscode.commands.executeCommand('eidos.openBoard', alpha);
    const board = [...api.boards].find((candidate) => candidate.project === alpha);
    assert.ok(board, 'a board of alpha');
    const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label));
    await until('the tab named for alpha', () => tabs().includes('Board · Alpha Streaming'));
    await board.receive({ type: 'project', root: beta.root });
    assert.equal(board.project, beta);
    await until('the same tab named for beta', () => tabs().includes('Board · Beta Streaming') && !tabs().includes('Board · Alpha Streaming'));
    await vscode.commands.executeCommand('eidos.openBoard', alpha);
    assert.equal(api.boards.size, 2);
  });

  let gamma;
  await check('REQ3: opening a file of an unlisted project adds it for the session, with Add to Workspace in its menu', async () => {
    const spec = path.join(home, 'gamma', blueprint.path);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(spec));
    gamma = await until('gamma joined', () => projects.all.find((project) => fs.realpathSync(project.root) === fs.realpathSync(path.join(home, 'gamma'))));
    const entry = projects.entryOf(gamma);
    assert.equal(entry.listed, false);
    assert.equal(entry.source, 'joined');
    const root = core.getChildren(undefined).find((node) => node.project === gamma);
    assert.equal(core.getTreeItem(root).contextValue, 'project:unlisted');
    await until('gamma read', () => gamma.index);
    const file = fs.readFileSync(path.join(home, 'Reelhouse.eidos-workspace'), 'utf8');
    assert.ok(!file.includes('./gamma'), 'the workspace file is not changed');
  });

  await check('REQ12, REQ4: Add to Workspace and Remove from Workspace run eidos workspace, and the views follow the file', async () => {
    await vscode.commands.executeCommand('eidos.addToWorkspace', gamma);
    await until('gamma listed', () => projects.entryOf(gamma)?.listed);
    assert.match(fs.readFileSync(path.join(home, 'Reelhouse.eidos-workspace'), 'utf8'), /"\.\/gamma"/);
    await vscode.commands.executeCommand('eidos.removeFromWorkspace', { entry: projects.entryOf(gamma) });
    await until('gamma no longer listed', () => projects.entryOf(gamma)?.listed === false);
    assert.ok(fs.existsSync(path.join(home, 'gamma', '.eidos')), 'removing never touches the project');
  });

  await check('REQ11, REQ14: a board whose project leaves the window closes', async () => {
    const betaBoard = [...api.boards].find((candidate) => candidate.project === beta);
    assert.ok(betaBoard, 'a board of beta');
    assert.equal(api.boards.size, 2);
    await vscode.commands.executeCommand('eidos.removeFromWorkspace', { entry: projects.entryOf(beta) });
    await until('beta gone from the window', () => !projects.all.includes(beta));
    await until("beta's board closed", () => !api.boards.has(betaBoard));
    assert.deepEqual([...api.boards].map((candidate) => candidate.project), [alpha]);
    await until('the open tab is the one board', () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.label.startsWith('Board')).length === 1);
  });

  await check('REQ1: Switch Workspace shows the projects of another workspace file', async () => {
    assert.equal(projects.workspaceFiles.length, 2);
    await projects.switchWorkspace(path.join(home, 'Studio.eidos-workspace'));
    assert.equal(projects.workspace.name, 'Studio');
    const listed = projects.entries.filter((shown) => shown.entry.listed).map((shown) => shown.entry.name);
    assert.deepEqual(listed, ['Alpha Streaming']);
    assert.ok(!projects.entries.some((shown) => shown.entry.name === 'Delta Streaming'));
    await projects.switchWorkspace(path.join(home, 'Reelhouse.eidos-workspace'));
    assert.equal(projects.workspace.name, 'Reelhouse');
  });

  await check('REQ2: the seeds folder never shows', async () => {
    assert.ok(projects.all.every((project) => !project.root.includes(`${path.sep}seeds${path.sep}`)));
  });

  console.log(['', 'Extension Development Host checks (Eidos workspace):', ...results, ''].join('\n'));
  if (results.some((line) => line.startsWith('✗'))) throw new Error('some checks failed');
};
