import type { RankedSession } from './sessionRanking';
import { formatRelativeTime, shortenPath } from './sessionRanking';

export interface SessionEntry {
  kind: 'session';
  ranked: RankedSession;
  label: string;
  description: string;
  detail: string;
}

export interface SeparatorEntry {
  kind: 'separator';
  label: string;
}

export type PickerEntry = SessionEntry | SeparatorEntry;

export interface PickerOptions {
  /** Keep only sessions run in the workspace, plus branch matches (wherever they ran). */
  onlyWorkspace: boolean;
  nowMs: number;
  homeDir: string;
}

/** Session text can contain `$(icon)` syntax, which QuickPick labels would render as an icon. */
function plain(text: string): string {
  return text.replace(/\$\(/g, () => '\\$(');
}

/**
 * Turns ranked sessions into grouped quick-pick rows. Label is the title, description is
 * the branch and age, detail is the working directory. Only titles are ever shown.
 */
export function buildPickerEntries(ranked: RankedSession[], options: PickerOptions): PickerEntry[] {
  const visible = options.onlyWorkspace
    ? ranked.filter((r) => r.branchMatch || r.inWorkspace)
    : ranked;
  const groups: { label: string; members: RankedSession[] }[] = [
    { label: 'Matches the PR branch', members: visible.filter((r) => r.branchMatch) },
    {
      label: 'In this workspace',
      members: visible.filter((r) => !r.branchMatch && r.inWorkspace),
    },
    {
      label: 'Other sessions',
      members: visible.filter((r) => !r.branchMatch && !r.inWorkspace),
    },
  ];
  const entries: PickerEntry[] = [];
  for (const group of groups) {
    if (group.members.length === 0) {
      continue;
    }
    entries.push({ kind: 'separator', label: group.label });
    for (const member of group.members) {
      entries.push(toEntry(member, options));
    }
  }
  return entries;
}

function toEntry(ranked: RankedSession, options: PickerOptions): SessionEntry {
  const { session } = ranked;
  const branch = session.gitBranch ?? session.startBranch ?? 'no branch';
  const parts = [
    ranked.branchMatch ? 'branch match' : undefined,
    plain(branch),
    formatRelativeTime(session.modifiedAt, options.nowMs),
  ].filter((p): p is string => p !== undefined);
  return {
    kind: 'session',
    ranked,
    label: plain(session.title),
    description: parts.join(' · '),
    detail: session.cwd ? plain(shortenPath(session.cwd, options.homeDir)) : 'unknown folder',
  };
}
