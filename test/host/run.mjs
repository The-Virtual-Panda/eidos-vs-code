// Runs the extension in a VS Code Extension Development Host against a scratch
// copy of an Eidos project, and the checks in suite.cjs inside it.
//
//   node test/host/run.mjs <project>               the project is copied; the original is never written
//   node test/host/run.mjs --workspace <project>   a folder holding an Eidos workspace file of copies of the project,
//                                                  and the checks in workspace.cjs (B-K57)
//
// VSCODE_PATH names the VS Code to run (default: the installed one on macOS, else a download).
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runTests } from '@vscode/test-electron';

const args = process.argv.slice(2);
const workspace = args.includes('--workspace');
const source = args.find((arg) => !arg.startsWith('--')) ?? process.env.EIDOS_TEST_PROJECT;
if (!source || !existsSync(path.join(source, '.eidos'))) {
  console.error('usage: node test/host/run.mjs [--workspace] <an Eidos project, copied before the test runs>');
  process.exit(2);
}
const scratch = mkdtempSync(path.join(tmpdir(), 'eidos-host-'));
const copy = (to) => cpSync(source, to, { recursive: true, filter: (file) => !file.includes(`${path.sep}.git${path.sep}`) });
const userData = path.join(scratch, 'user-data');
const macCode = '/Applications/Visual Studio Code.app/Contents/MacOS/Electron';
const vscodeExecutablePath = process.env.VSCODE_PATH ?? (existsSync(macCode) ? macCode : undefined);

// The workspace run keeps eidos's own lists (the projects and workspaces this machine knows) in the scratch folder, so the
// copies never join the person's
const env = workspace ? { EIDOS_APP_DATA: path.join(scratch, 'app-data'), EIDOS_NO_TELEMETRY: '1' } : {};

// A folder as a developer has one: an Eidos workspace file listing Beta, then Alpha (copies of one project, so every id
// is in both), then Delta, which is not on this computer; Gamma, a project the file does not list; a seeds folder; and
// Studio, a second workspace file listing Alpha alone, for Switch Workspace.
function workspaceFolder() {
  const home = path.join(scratch, 'home');
  mkdirSync(home);
  const projectId = (folder) => JSON.parse(execFileSync('eidos', ['project', 'id', folder, '--json'], { cwd: home, env: { ...process.env, ...env } }).toString()).id;
  const listed = [];
  for (const [folder, name] of [['beta', 'Beta Streaming'], ['alpha', 'Alpha Streaming'], ['delta', 'Delta Streaming']]) {
    copy(path.join(home, folder));
    listed.push({ id: projectId(path.join(home, folder)), name, path: `./${folder}` });
  }
  rmSync(path.join(home, 'delta'), { recursive: true, force: true });
  copy(path.join(home, 'gamma'));
  copy(path.join(home, 'seeds', 'starter'));
  writeFileSync(path.join(home, 'Reelhouse.eidos-workspace'), `${JSON.stringify({ eidos_workspace: 1, name: 'Reelhouse', projects: listed }, null, 2)}\n`);
  writeFileSync(path.join(home, 'Studio.eidos-workspace'), `${JSON.stringify({ eidos_workspace: 1, name: 'Studio', projects: [listed[1]] }, null, 2)}\n`);
  return home;
}

let folder;
if (workspace) folder = workspaceFolder();
else {
  folder = path.join(scratch, 'project');
  copy(folder);
}

try {
  await runTests({
    vscodeExecutablePath,
    // EIDOS_EXTENSION_PATH runs the checks on another build, an unpacked VSIX's extension/ folder
    extensionDevelopmentPath: path.resolve(process.env.EIDOS_EXTENSION_PATH ?? '.'),
    extensionTestsPath: path.resolve(workspace ? 'test/host/workspace.cjs' : 'test/host/suite.cjs'),
    launchArgs: [folder, '--disable-extensions', '--user-data-dir', userData, '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust'],
    extensionTestsEnv: { EIDOS_TEST_PROJECT: folder, ...env },
  });
} catch (error) {
  console.error(`✗ the Extension Development Host tests failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (!process.env.EIDOS_KEEP_SCRATCH) rmSync(scratch, { recursive: true, force: true });
}
