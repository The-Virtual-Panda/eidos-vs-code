// A project's own look, where VS Code can draw it (B-K57 REQ5): the app's icons
// are Lucide's, and a tree draws only VS Code's codicons, so an icon shows only
// where one maps plainly onto the other. Any other look keeps the layers icon.
import type { ProjectLook } from './shapes.ts';

const codicons: Record<string, string> = {
  'bar-chart': 'graph',
  beaker: 'beaker',
  'flask-conical': 'beaker',
  book: 'book',
  'book-open': 'book',
  bug: 'bug',
  calendar: 'calendar',
  cloud: 'cloud',
  code: 'code',
  'code-xml': 'code',
  database: 'database',
  flame: 'flame',
  folder: 'folder',
  'git-branch': 'git-branch',
  github: 'github',
  globe: 'globe',
  'graduation-cap': 'mortar-board',
  heart: 'heart',
  home: 'home',
  house: 'home',
  key: 'key',
  layers: 'layers',
  lightbulb: 'lightbulb',
  lock: 'lock',
  mail: 'mail',
  map: 'map',
  megaphone: 'megaphone',
  'message-square': 'comment',
  package: 'package',
  rocket: 'rocket',
  search: 'search',
  settings: 'settings-gear',
  shield: 'shield',
  star: 'star-full',
  tag: 'tag',
  terminal: 'terminal',
  user: 'account',
  users: 'organization',
};

// The app's named tones, as theme colors a tree icon can take; a color given as #rrggbb has none
const tones: Record<string, string> = {
  red: 'charts.red',
  orange: 'charts.orange',
  yellow: 'charts.yellow',
  green: 'charts.green',
  teal: 'terminal.ansiCyan',
  cyan: 'terminal.ansiCyan',
  blue: 'charts.blue',
  purple: 'charts.purple',
  pink: 'terminal.ansiMagenta',
  magenta: 'terminal.ansiMagenta',
};

export interface TreeLook {
  icon: string;
  color: string | null;
}

export function treeLook(look: ProjectLook | null): TreeLook {
  const named = look?.icon?.startsWith('lucide:') ? look.icon.slice('lucide:'.length) : null;
  const icon = (named && codicons[named]) || 'layers';
  const color = look?.color ? (tones[look.color.toLowerCase()] ?? null) : null;
  return { icon, color };
}
