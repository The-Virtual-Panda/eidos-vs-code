// Which project a command, an id, or a search means when a window shows several
// (B-K57 REQ8 to REQ10). Plain functions over any project shape, tested without VS Code.

export interface TargetInput<P> {
  // the item the command was run on
  given?: P | null;
  // the project of the file open in the editor
  openFile?: P | null;
  focused?: P | null;
  lastUsed?: P | null;
  all: readonly P[];
}

// The project a command acts on (REQ8): the one it was asked from, else the open file's, else the focused one, else the
// last one used, else the only one. Null means none of these answers, and the developer is asked.
export function commandTarget<P>(input: TargetInput<P>): P | null {
  if (input.given) return input.given;
  if (input.openFile) return input.openFile;
  if (input.focused) return input.focused;
  if (input.lastUsed) return input.lastUsed;
  if (input.all.length === 1) return input.all[0] ?? null;
  return null;
}

// The projects an id means (REQ10): the project of the file it is written in when that project has it, else every
// other project that has it, in the window's order
export function idMatches<P>(near: P | undefined, projects: readonly P[], has: (project: P) => boolean): P[] {
  if (near && has(near)) return [near];
  return projects.filter((project) => project !== near && has(project));
}

// Whether a word of the name starts with the prefix, case aside: `jira` and `sync` both name Jira Sync
export function startsAWord(name: string, prefix: string): boolean {
  const wanted = prefix.trim().toLowerCase();
  if (!wanted) return false;
  const lowered = name.toLowerCase();
  for (let at = 0; at < lowered.length; at++) {
    const startsWord = at === 0 || !/[\p{L}\p{N}]/u.test(lowered[at - 1] ?? '');
    if (startsWord && lowered.startsWith(wanted, at)) return true;
  }
  return false;
}

export interface Scope<P> {
  projects: P[];
  // the words to search for, the prefix taken off
  words: string;
  // whether a `name:` prefix narrowed the projects
  narrowed: boolean;
}

// What Go to searches (REQ9): a project's name and a colon (`jira:`) narrows it to the projects whose name has a word
// starting so; a prefix naming none is searched as written
export function parseScope<P extends { name: string }>(query: string, projects: readonly P[]): Scope<P> {
  const match = /^\s*([^:]+?)\s*:(.*)$/s.exec(query);
  if (match) {
    const prefix = match[1] ?? '';
    const named = projects.filter((project) => startsAWord(project.name, prefix));
    if (named.length > 0) return { projects: named, words: (match[2] ?? '').trim(), narrowed: true };
  }
  return { projects: [...projects], words: query.trim(), narrowed: false };
}

// Runs `run` on every item, at most `limit` at once, the answers in the items' order
export async function mapBounded<T, R>(items: readonly T[], limit: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const answers: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      const item = items[index] as T;
      answers[index] = await run(item, index);
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => worker());
  await Promise.all(workers);
  return answers;
}
