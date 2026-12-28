import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  chooseWorkspaceFile,
  findProjectRoots,
  findRootAbove,
  folderTitle,
  foldersToScan,
  isInside,
  matchesKey,
  projectList,
  projectTitle,
  skipsFolder,
  workspaceFilesIn,
} from '../src/core/workspace.ts';
import { readKnownProjects, readProjectLook, readWorkspaceShow } from '../src/core/shapes.ts';
import type { KnownProject, WorkspaceShow } from '../src/core/shapes.ts';
import { treeLook } from '../src/core/look.ts';

const home = mkdtempSync(path.join(tmpdir(), 'eidos-discovery-'));

function project(...parts: string[]): string {
  const root = path.join(home, ...parts);
  mkdirSync(path.join(root, '.eidos'), { recursive: true });
  writeFileSync(path.join(root, '.eidos', 'Framework.yaml'), 'eidos_version: 5.17.0\n');
  return root;
}

// a folder of repositories, each with its project, and the copies and samples a repository carries
const core = project('eidosmd', 'Blueprints');
const kit = project('test-kit');
const deep = project('one', 'two', 'three');
project('one', 'two', 'three', 'four', 'too-deep');
project('test-kit', 'specs', 'nested');
project('eidos.standard', 'seeds', 'starter');
project('eidosmd', 'node_modules', 'pkg');
project('eidosmd', '.claude', 'worktrees', 'copy', 'Blueprints');
project('app', 'test', 'fixture-project');
project('app', 'fixtures', 'sample');
project('app', 'dist', 'built');
project('trial');
mkdirSync(path.join(home, 'not-a-project', '.eidos'), { recursive: true });
writeFileSync(path.join(home, 'Eidos MD.eidos-workspace'), '{}');
writeFileSync(path.join(home, 'A Other.eidos-workspace'), '{}');
writeFileSync(path.join(home, 'notes.md'), '');

test('finds every project up to three folders down, passing over copies, samples, and the inside of a project', async () => {
  assert.deepEqual(await findProjectRoots(home), [core, deep, kit].sort());
});

test('what is skipped is judged below the folder opened, so a seed or a fixture opened itself is found', async () => {
  assert.deepEqual(await findProjectRoots(path.join(home, 'eidos.standard', 'seeds')), [path.join(home, 'eidos.standard', 'seeds', 'starter')]);
  const opened = project('fixtures');
  assert.deepEqual(await findProjectRoots(opened), [opened]);
});

test('skips hidden folders, installed packages, build output, tests, fixtures, trials, and seeds', () => {
  for (const name of ['.git', '.claude', 'node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'test', 'tests', 'fixture', 'fixtures', 'trial', 'seeds', 'Tests']) assert.equal(skipsFolder(name), true, name);
  for (const name of ['specs', 'eidosmd', 'Blueprints', 'testing']) assert.equal(skipsFolder(name), false, name);
});

test('the workspace files at the top of a folder, the one chosen kept while it is there', async () => {
  const files = await workspaceFilesIn(home);
  assert.deepEqual(files.map((file) => path.basename(file)), ['A Other.eidos-workspace', 'Eidos MD.eidos-workspace']);
  assert.equal(chooseWorkspaceFile(files, null), files[0]);
  assert.equal(chooseWorkspaceFile(files, files[1] ?? null), files[1]);
  assert.equal(chooseWorkspaceFile(files, path.join(home, 'gone.eidos-workspace')), files[0]);
  assert.equal(chooseWorkspaceFile([], null), null);
});

test('a workspace speaks for its folder and everything beneath it; a folder beside it is scanned', () => {
  assert.deepEqual(foldersToScan(['/r', '/r/eidosmd', '/elsewhere', '/elsewhere'], '/r'), ['/elsewhere']);
  assert.deepEqual(foldersToScan(['/r', '/s'], null), ['/r', '/s']);
  assert.equal(isInside('/r/a/b.md', '/r'), true);
  assert.equal(isInside('/r', '/r'), true);
  assert.equal(isInside('/rest/a.md', '/r'), false);
});

test("a file's project is found from its folder up", async () => {
  assert.equal(await findRootAbove(path.join(kit, 'specs', 'a.md')), kit);
  assert.equal(await findRootAbove(path.join(kit, '.eidos', 'Framework.yaml')), kit);
  assert.equal(await findRootAbove(path.join(home, 'notes.md')), null);
});

test('a project no workspace names takes its own title, else its folder; a Blueprints folder its repository', () => {
  const known: KnownProject[] = [{ name: 'test-kit', title: 'Eidos Test Kit', root: kit, id: 'k1', missing: false }];
  assert.equal(projectTitle(kit, known), 'Eidos Test Kit');
  assert.equal(projectTitle(core, known), 'eidosmd');
  assert.equal(folderTitle('/x/eidos-jira/Blueprints'), 'eidos-jira');
  assert.equal(folderTitle('/x/reelhouse'), 'reelhouse');
});

const workspace: WorkspaceShow = {
  file: '/r/Eidos MD.eidos-workspace',
  name: 'Eidos MD',
  projects: [
    { id: 'id-core', name: 'Eidos Core', path: './eidosmd/Blueprints', state: 'ready', root: '/r/eidosmd/Blueprints' },
    { id: 'id-jira', name: 'Jira Sync', path: './eidos-jira/Blueprints', state: 'elsewhere', root: '/moved/eidos-jira/Blueprints' },
    { id: 'id-gone', name: 'Gone', path: './gone', state: 'missing', root: null },
  ],
};

test("the workspace's projects come first, in its order and by its names, then those beside it, then those joined, each once", () => {
  const list = projectList({
    workspace,
    discovered: ['/s/other', '/r/eidosmd/Blueprints'],
    joined: ['/r/eidos-test-kit', '/s/other'],
    known: [{ name: 'other', title: 'Other Project', root: '/s/other', id: 'id-other', missing: false }],
  });
  assert.deepEqual(
    list.map((entry) => [entry.name, entry.root, entry.state, entry.listed, entry.source, entry.id]),
    [
      ['Eidos Core', '/r/eidosmd/Blueprints', 'ready', true, 'workspace', 'id-core'],
      ['Jira Sync', '/moved/eidos-jira/Blueprints', 'elsewhere', true, 'workspace', 'id-jira'],
      ['Gone', null, 'missing', true, 'workspace', 'id-gone'],
      ['Other Project', '/s/other', 'ready', false, 'folder', 'id-other'],
      ['eidos-test-kit', '/r/eidos-test-kit', 'ready', false, 'joined', null],
    ],
  );
});

test('a project kept for the window is found again by its id or its folder', () => {
  assert.equal(matchesKey({ root: '/r/a', id: null }, { root: '/r/a/', id: 'x' }), true);
  assert.equal(matchesKey({ root: '/old/a', id: 'x' }, { root: '/new/a', id: 'x' }), true);
  assert.equal(matchesKey({ root: '/r/a', id: 'x' }, { root: '/r/b', id: 'y' }), false);
  assert.equal(matchesKey(undefined, { root: '/r/a', id: null }), false);
});

test('reads eidos workspace show --json, a project not on this computer with no folder', () => {
  const read = readWorkspaceShow({ ...workspace, projects: [...workspace.projects, { id: 'z', name: 'Z', path: './z', state: 'missing', root: '/ignored' }] });
  assert.equal(read?.projects.length, 4);
  assert.equal(read?.projects[3]?.root, null);
  assert.equal(readWorkspaceShow({ file: 'x', name: 'x', projects: [{ id: 'a', name: 'a', path: '.', state: 'lost', root: null }] }), null);
  assert.equal(readWorkspaceShow([]), null);
});

test('reads eidos projects --json and eidos icons list --json', () => {
  assert.deepEqual(readKnownProjects({ projects: [{ name: 'academy', root: '/a', title: 'Academy', id: 'i', missing: false }, { name: 'b', root: '/b' }] }), [
    { name: 'academy', title: 'Academy', root: '/a', id: 'i', missing: false },
    { name: 'b', title: 'b', root: '/b', id: null, missing: false },
  ]);
  assert.deepEqual(readProjectLook({ icons: [{ kind: 'folder', key: 'specs', icon: 'lucide:frame' }, { kind: 'project', key: '', icon: 'lucide:book', color: 'blue' }] }), { icon: 'lucide:book', color: 'blue' });
  assert.deepEqual(readProjectLook({ icons: [] }), { icon: null, color: null });
});

test("a project's icon shows where a codicon draws it, its tone where VS Code has one, else the layers icon", () => {
  assert.deepEqual(treeLook({ icon: 'lucide:graduation-cap', color: 'blue' }), { icon: 'mortar-board', color: 'charts.blue' });
  assert.deepEqual(treeLook({ icon: 'lucide:clapperboard', color: '#a8492a' }), { icon: 'layers', color: null });
  assert.deepEqual(treeLook({ icon: '🎬', color: null }), { icon: 'layers', color: null });
  assert.deepEqual(treeLook(null), { icon: 'layers', color: null });
});
