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

export type ServerEvent =
  | { type: 'snapshot'; chat: Chat; items: Item[]; permissions: Permission[] }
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
