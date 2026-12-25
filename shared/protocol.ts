export type ProviderId = 'claude' | 'codex' | 'agy';
export const PROVIDERS: ProviderId[] = ['claude', 'codex', 'agy'];
export const PROVIDER_NAMES: Record<ProviderId, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };

export type ChatStatus = 'idle' | 'running' | 'waiting' | 'interrupted' | 'failed';
export type ChatKind = 'project' | 'general';

export interface Diff { path: string; patch: string }

export type TextItem = { id: string; kind: 'user' | 'text' | 'thinking' | 'notice'; text: string };
export type ToolItem = {
  id: string; kind: 'tool'; title: string; detail?: string; output?: string;
  status: 'running' | 'done' | 'failed' | 'denied'; diffs?: Diff[];
};
export type Item = TextItem | ToolItem;

export interface Question { id: string; header?: string; question: string; multi?: boolean; options: { label: string; description?: string }[] }
export interface Permission {
  id: string; title: string; detail?: string; reason?: string; diffs?: Diff[];
  options: { id: string; label: string; tone: 'allow' | 'deny' }[];
  questions?: Question[];
}
export type Answers = Record<string, string[]>;

export interface Mode { id: string; label: string; description: string; dangerous?: boolean }
export interface Model { id: string; label: string; description?: string; efforts: string[]; isDefault?: boolean }
export interface ProviderInfo { id: ProviderId; name: string; models: Model[]; modes: Mode[]; defaultMode: string; error?: string }

export interface Chat {
  id: string; provider: ProviderId; nativeId: string; title: string; cwd: string; kind: ChatKind;
  status: ChatStatus; mode: string; model: string | null; effort: string | null; updatedAt: number;
  /** Set while the chat exists only in the Antigravity desktop app. */
  origin?: 'app';
}

export interface UsageWindow { label: string; usedPercent: number; resetsAt: number | null }
export interface Usage { provider: ProviderId; plan?: string; windows: UsageWindow[]; error?: string }

/** A message waiting for the agent to finish. */
export interface Queued { id: number; text: string }
export interface SavedPrompt { id: number; title: string; text: string }
export interface SearchResult { chat: Chat; itemId: string; /** Matches sit between \u0001 and \u0002. */ snippet: string }
export interface GitFile { path: string; state: 'untracked' | 'new' | 'changed' | 'deleted' | 'renamed' | 'conflict'; from?: string }
export type GitStatus = { repo: false } | {
  repo: true; root: string; branch: string | null; commits: boolean; files: GitFile[]; total: number;
  push: { to: string; ahead: number; behind: number } | null;
};

/** Attached files travel as plain lines at the end of a message, so they survive in each agent's own history. */
const FILES = '\n\nAttached files:\n';
export const withFiles = (text: string, paths: string[]) => paths.length ? text + FILES + paths.map(p => `- ${p}`).join('\n') : text;
export function splitFiles(message: string): { text: string; files: string[] } {
  const at = message.lastIndexOf(FILES), lines = at < 0 ? [] : message.slice(at + FILES.length).trimEnd().split('\n');
  return lines.length && lines.every(l => /^- \/.*\/uploads\/[0-9a-f]{16}\/[^/]+$/.test(l)) ? { text: message.slice(0, at), files: lines.map(l => l.slice(2)) } : { text: message, files: [] };
}
export const uploadId = (path: string) => path.split('/').slice(-2).join('/');

export type ServerEvent =
  | { type: 'snapshot'; chat: Chat; items: Item[]; permissions: Permission[]; queue: Queued[] }
  | { type: 'queue'; chatId: string; queue: Queued[] }
  | { type: 'chat'; chat: Chat }
  | { type: 'item'; chatId: string; item: Item }
  | { type: 'delta'; chatId: string; itemId: string; kind: 'text' | 'thinking'; text: string }
  | { type: 'permission'; chatId: string; permission: Permission }
  | { type: 'permissionGone'; chatId: string; id: string }
  | { type: 'error'; chatId?: string; message: string };

export type ClientEvent =
  | { type: 'presence'; visible: boolean }
  | { type: 'subscribe'; chatId: string }
  | { type: 'unsubscribe'; chatId: string };
