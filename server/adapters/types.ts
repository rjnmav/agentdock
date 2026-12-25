import type { Answers, Chat, ChatKind, Item, Permission, ProviderId, ProviderInfo, Usage } from '../../shared/protocol.ts';
import type { Picture } from '../uploads.ts';

export interface SessionOptions { nativeId?: string; cwd: string; model: string | null; effort: string | null; mode: string }

/** What a running agent reports back, already in the common format. */
export interface Sink {
  item(item: Item): void;
  delta(itemId: string, kind: 'text' | 'thinking', text: string): void;
  permission(p: Permission): void;
  permissionGone(id: string): void;
  /** The agent began working without a new prompt (for example a background task finished). */
  active(): void;
  turnDone(result: { ok: boolean; stopped?: boolean; error?: string }): void;
  mode(mode: string): void;
  closed(reason?: string): void;
}

export interface LiveSession {
  nativeId: string;
  /** `pictures` are also listed in the text, by path. */
  prompt(text: string, pictures: Picture[]): Promise<void> | void;
  answer(permissionId: string, optionId: string, answers?: Answers): void;
  interrupt(): void;
  /** Returns false if the change needs the session to be restarted. */
  configure(change: Partial<Pick<SessionOptions, 'mode' | 'model' | 'effort'>>): Promise<boolean>;
  close(): void;
}

export interface NativeSession { nativeId: string; title: string; cwd: string; updatedAt: number; origin?: 'app' }

export interface Adapter {
  id: ProviderId;
  /** False when its command-line tool is not on this computer. */
  installed?(): boolean;
  info(): Promise<ProviderInfo>;
  usage(): Promise<Usage>;
  list(): Promise<NativeSession[]>;
  origin?(nativeId: string): 'app' | undefined;
  history(nativeId: string, cwd: string): Promise<Item[]>;
  open(options: SessionOptions, sink: Sink): Promise<LiveSession>;
  shutdown(): void;
}
export type { Chat, ChatKind };
