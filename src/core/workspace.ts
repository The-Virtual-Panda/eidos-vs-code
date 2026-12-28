// Which Eidos projects a window shows (B-K57 REQ1 to REQ3): the projects of the
// Eidos workspace file at the top of an open folder, in its order and by its
// names, then the projects found in the open folders it does not speak for,
// then the projects joined for the session by opening one of their files.
// Plain functions on paths and the CLI's --json, so they are tested without VS Code.
import path from 'node:path';
import { readdir } from 'node:fs/promises';
import type { KnownProject, WorkspaceShow, WorkspaceState } from './shapes.ts';

export const workspaceExtension = '.eidos-workspace';

const markerFiles = new Set(['Framework.yaml', 'Framework.yml', 'Framework.json']);

// The copies and samples a repository carries, passed over when looking for projects (REQ2)
const skippedNames = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'test', 'tests', 'fixture', 'fixtures', 'trial', 'trials', 'seeds']);

export function skipsFolder(name: string): boolean {
  return name.startsWith('.') || skippedNames.has(name.toLowerCase());
}

export interface Entry {
  name: string;
  isDirectory(): boolean;
}

// What the discovery reads of the disk, so a test can hand it a folder of its own
export interface Disk {
  list(folder: string): Promise<Entry[]>;
}

export const disk: Disk = {
  list: (folder) => readdir(folder, { withFileTypes: true }).catch(() => []),
};

// macOS and Windows file systems are case-insensitive, and VS Code may hand a drive letter in either case
export function pathKey(file: string): string {
  const normalized = path.normalize(file).replace(/[\\/]+$/, '');
  if (process.platform === 'linux') return normalized;
  return normalized.toLowerCase();
}

export function samePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

// Whether `file` is `folder` or beneath it
export function isInside(file: string, folder: string): boolean {
  const relative = path.relative(pathKey(folder), pathKey(file));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function holdsMarker(folder: string, from: Disk): Promise<boolean> {
  const inside = await from.list(path.join(folder, '.eidos'));
  return inside.some((entry) => !entry.isDirectory() && markerFiles.has(entry.name));
}

// The workspace files at the top of a folder, by name
export async function workspaceFilesIn(folder: string, from: Disk = disk): Promise<string[]> {
  const entries = await from.list(folder);
  return entries
    .filter((entry) => !entry.isDirectory() && entry.name.endsWith(workspaceExtension) && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
    .map((name) => path.join(folder, name));
}

// The one workspace a window shows: the one chosen with Switch Workspace while it is still there, else the first
export function chooseWorkspaceFile(candidates: readonly string[], remembered: string | null): string | null {
  if (remembered) {
    const kept = candidates.find((candidate) => samePath(candidate, remembered));
    if (kept) return kept;
  }
  return candidates[0] ?? null;
}

// The open folders the workspace does not speak for: it speaks for the folder its file is in and everything beneath it
export function foldersToScan(open: readonly string[], governed: string | null): string[] {
  const kept: string[] = [];
  for (const folder of open) {
    if (governed && isInside(folder, governed)) continue;
    if (kept.some((other) => samePath(other, folder))) continue;
    kept.push(folder);
  }
  return kept;
}

// Every project in a folder, up to three folders below it, never looking inside a project found. What is skipped
// is judged below the folder, so a fixture or a seed opened as the folder itself is still found.
export async function findProjectRoots(folder: string, from: Disk = disk, depth = 3): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, level: number): Promise<void> => {
    const entries = await from.list(dir);
    if (entries.some((entry) => entry.isDirectory() && entry.name === '.eidos') && (await holdsMarker(dir, from))) {
      found.push(dir);
      return;
    }
    if (level >= depth) return;
    const below = entries.filter((entry) => entry.isDirectory() && !skipsFolder(entry.name));
    await Promise.all(below.map((entry) => walk(path.join(dir, entry.name), level + 1)));
  };
  await walk(folder, 0);
  return found.sort((left, right) => left.localeCompare(right));
}

// The project a file is in, looked for from its folder up; null for a file of no project
export async function findRootAbove(file: string, from: Disk = disk): Promise<string | null> {
  let dir = path.dirname(file);
  for (;;) {
    if (await holdsMarker(dir, from)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// A project's name from its folder: a `Blueprints` folder is named for the repository it is in
export function folderTitle(root: string): string {
  const base = path.basename(root);
  if (base.toLowerCase() === 'blueprints') return path.basename(path.dirname(root)) || base;
  return base;
}

// A project no workspace names: its own title on this machine's list, else its folder's name
export function projectTitle(root: string, known: readonly KnownProject[]): string {
  return known.find((entry) => samePath(entry.root, root))?.title ?? folderTitle(root);
}

export interface ListedProject {
  // the folder it opens from; null for a project of the workspace that is not on this computer
  root: string | null;
  id: string | null;
  name: string;
  state: WorkspaceState;
  // whether the workspace file lists it
  listed: boolean;
  source: 'workspace' | 'folder' | 'joined';
}

export interface ListInput {
  workspace: WorkspaceShow | null;
  // the projects found in the folders the workspace does not speak for, in the order found
  discovered: readonly string[];
  // the projects joined for the session by opening one of their files, in the order joined
  joined: readonly string[];
  known: readonly KnownProject[];
}

// The projects in the order the views show them: the workspace's, then the ones found beside it, then the ones joined.
// A project shows once, where it first comes.
export function projectList(input: ListInput): ListedProject[] {
  const list: ListedProject[] = [];
  const seen = new Set<string>();
  const seenIds = new Set<string>();
  const add = (project: ListedProject) => {
    if (project.root) {
      const key = pathKey(project.root);
      if (seen.has(key)) return;
      seen.add(key);
    } else if (project.id) {
      if (seenIds.has(project.id)) return;
      seenIds.add(project.id);
    }
    list.push(project);
  };
  for (const entry of input.workspace?.projects ?? []) {
    add({ root: entry.root, id: entry.id, name: entry.name, state: entry.state, listed: true, source: 'workspace' });
  }
  const knownId = (root: string) => input.known.find((entry) => samePath(entry.root, root))?.id ?? null;
  for (const root of input.discovered) add({ root, id: knownId(root), name: projectTitle(root, input.known), state: 'ready', listed: false, source: 'folder' });
  for (const root of input.joined) add({ root, id: knownId(root), name: projectTitle(root, input.known), state: 'ready', listed: false, source: 'joined' });
  return list;
}

// A project as the window keeps it between sessions (its focus, the last used): its folder and its id, either one finding it again
export interface ProjectKey {
  root: string | null;
  id: string | null;
}

export function keyOf(project: { root: string | null; id: string | null }): ProjectKey {
  return { root: project.root, id: project.id };
}

export function matchesKey(key: ProjectKey | null | undefined, project: { root: string | null; id: string | null }): boolean {
  if (!key) return false;
  if (key.id && project.id && key.id === project.id) return true;
  return Boolean(key.root && project.root && samePath(key.root, project.root));
}
