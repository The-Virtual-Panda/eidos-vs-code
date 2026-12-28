// When each project is read (B-K57 REQ14): a project is read when it is
// needed, and the rest one at a time once the window is quiet, so ids hover
// everywhere without the start reading every project. A background read never
// holds up a needed one: it waits until no needed read runs and the window has
// been quiet a while. Whether a project is in use (on screen now) is the
// caller's to say; a project in use is never left to the background.

export interface ReadQueueOptions<P> {
  // reads the project, or settles at once when it holds nothing new to read
  read(project: P): Promise<void>;
  // whether a read would bring anything: never read, or changed since
  needsRead(project: P): boolean;
  // whether the background reads it: by default whenever it needs a read; a caller that leaves a changed project
  // for its next need says only the ones never read
  readsInBackground?(project: P): boolean;
  // whether the project is in use now, so the background passes over it
  inUse?(project: P): boolean;
  // how long the window stays quiet before a background read starts
  quietMs: number;
  // each read as it starts, for the log and the tests
  started?(project: P, why: 'need' | 'background'): void;
}

export class ReadQueue<P> {
  private readonly options: ReadQueueOptions<P>;
  private waiting: P[] = [];
  private needed = 0;
  private background: P | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(options: ReadQueueOptions<P>) {
    this.options = options;
  }

  // The project is needed (on screen, searched, a command's target): read it now if it needs it. Being needed reads a
  // project; it does not keep it in use.
  async need(project: P): Promise<void> {
    this.waiting = this.waiting.filter((other) => other !== project);
    clearTimeout(this.timer);
    this.needed++;
    try {
      if (this.options.needsRead(project)) this.options.started?.(project, 'need');
      await this.options.read(project);
    } finally {
      this.needed--;
      this.kick();
    }
  }

  inUse(project: P): boolean {
    return this.options.inUse?.(project) ?? false;
  }

  // The projects to read in the background, in this order; one in use, or with nothing to read, is passed over
  queue(projects: readonly P[]): void {
    this.waiting = [...projects];
    this.kick();
  }

  forget(project: P): void {
    this.waiting = this.waiting.filter((other) => other !== project);
  }

  // Whether a background read is waiting or running, for the tests
  get idle(): boolean {
    return this.background === null && this.waiting.every((project) => !this.backgroundReads(project));
  }

  private backgroundReads(project: P): boolean {
    if (this.inUse(project)) return false;
    return (this.options.readsInBackground ?? this.options.needsRead)(project);
  }

  private kick(): void {
    clearTimeout(this.timer);
    if (this.disposed || this.waiting.length === 0) return;
    this.timer = setTimeout(() => void this.step(), this.options.quietMs);
  }

  private async step(): Promise<void> {
    if (this.disposed || this.needed > 0 || this.background !== null) return;
    let project = this.waiting.shift();
    while (project !== undefined && !this.backgroundReads(project)) project = this.waiting.shift();
    if (project === undefined) return;
    this.background = project;
    try {
      this.options.started?.(project, 'background');
      await this.options.read(project);
    } catch {
      // a project that cannot be read says so on its own root; the queue goes on with the next
    } finally {
      this.background = null;
      this.kick();
    }
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.waiting = [];
  }
}
