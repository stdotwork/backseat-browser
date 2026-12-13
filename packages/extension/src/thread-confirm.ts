import type { ToolSession } from '@backseat-browser/protocol';

import type { PromptRequester } from './permissions';

/**
 * A question only the owner answers, in the side panel: is this session the T3 thread whose claim code it presented?
 * Asked where the daemon can prove no thread (Windows). It is never sent to the daemon, so no agent's chat is asked it,
 * and only the panel's `panel.confirmThread` answers it; `prompt.decide`, the request an answer in the agent's chat
 * becomes, looks only at permission prompts.
 */
export interface ThreadConfirm {
  id: string;
  session: ToolSession;
  /** The T3 thread the code was sent to. */
  threadId: string;
}

export type ThreadConfirmDecision = 'yes' | 'no';

export interface ThreadConfirmsOptions {
  timeoutMs?: number | (() => number | Promise<number>);
  onChange?: (pending: ThreadConfirm[]) => void;
  makeId?: () => string;
}

interface Pending extends ThreadConfirm {
  resolve(decision: ThreadConfirmDecision): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const WITHDRAWN = 'The agent stopped waiting for this claim, so the question to the owner was withdrawn.';
const GONE = 'The claim code is no longer valid, so the question to the owner was withdrawn.';
const TIMED_OUT =
  'The owner did not confirm in time that this session is the T3 thread this claim code was sent to. Ask the owner to share the tab from the side panel.';

/** Why a question was withdrawn when its claim code went: `gone`'s own reason when it gave one. */
function goneReason(gone: AbortSignal | undefined): Error {
  return gone?.reason instanceof Error ? gone.reason : new Error(GONE);
}

/**
 * The waiting questions, one per session at most, and one per claim code: `ClaimStore.holdForConfirm` holds the code for
 * the session before it is asked, and refuses every other session the code meanwhile. So no cap is needed: there are no
 * more questions than live codes the owner issued from the panel (at most 30 are kept). Each waits as a permission prompt
 * does: until the owner answers in the side panel, it times out, the session ends, the daemon stops waiting for the
 * claim, or the code expires or is withdrawn, and all but an answer fail the claim.
 */
export class ThreadConfirms {
  private readonly pending = new Map<string, Pending>();
  private readonly timeoutMs: number | (() => number | Promise<number>);
  private readonly onChange: (pending: ThreadConfirm[]) => void;
  private readonly makeId: () => string;

  constructor(options: ThreadConfirmsOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.onChange = options.onChange ?? (() => undefined);
    this.makeId = options.makeId ?? (() => crypto.randomUUID());
  }

  /** How long a question waits for the owner's answer: the permission timeout. */
  async timeout(): Promise<number> {
    const timeoutMs = typeof this.timeoutMs === 'function' ? await this.timeoutMs() : this.timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('The permission timeout is invalid');
    return timeoutMs;
  }

  /**
   * Waits for the owner's answer. Throws when it times out, the session ends, `requester`'s signal aborts, or `gone`
   * aborts (the claim code expired or was withdrawn meanwhile), with `gone`'s reason when it is an error.
   */
  async ask(session: ToolSession, threadId: string, requester?: PromptRequester, gone?: AbortSignal): Promise<ThreadConfirmDecision> {
    if ([...this.pending.values()].some((waiting) => waiting.session.id === session.id)) {
      throw new Error('The owner is already being asked which T3 thread this session is. Wait for that answer.');
    }
    const id = this.makeId();
    const timeoutMs = await this.timeout();
    const signal = requester?.signal;
    if (signal?.aborted === true) throw new Error(WITHDRAWN);
    if (gone?.aborted === true) throw goneReason(gone);
    return await new Promise<ThreadConfirmDecision>((resolve, reject) => {
      const withdraw = (): void => {
        done();
        if (this.remove(id) !== undefined) reject(new Error(WITHDRAWN));
      };
      const lapse = (): void => {
        done();
        if (this.remove(id) !== undefined) reject(goneReason(gone));
      };
      const done = (): void => {
        signal?.removeEventListener('abort', withdraw);
        gone?.removeEventListener('abort', lapse);
      };
      const timer = setTimeout(() => {
        done();
        if (this.remove(id) !== undefined) reject(new Error(TIMED_OUT));
      }, timeoutMs);
      this.pending.set(id, {
        id,
        // Only what the panel shows: the stored session also holds its tabs and approvals.
        session: { id: session.id, name: session.name },
        threadId,
        resolve: (decision) => {
          done();
          resolve(decision);
        },
        reject: (error) => {
          done();
          reject(error);
        },
        timer,
      });
      signal?.addEventListener('abort', withdraw, { once: true });
      gone?.addEventListener('abort', lapse, { once: true });
      this.emit();
    });
  }

  /** The owner's answer in the side panel. */
  decide(id: string, decision: ThreadConfirmDecision): void {
    if (decision !== 'yes' && decision !== 'no') throw new Error('Invalid answer');
    const waiting = this.remove(id);
    if (waiting === undefined) throw new Error('That question is no longer waiting');
    waiting.resolve(decision);
  }

  cancelSession(sessionId: string): void {
    for (const waiting of this.pending.values()) {
      if (waiting.session.id !== sessionId) continue;
      this.remove(waiting.id);
      waiting.reject(new Error('The session ended before the owner answered.'));
    }
  }

  list(): ThreadConfirm[] {
    return [...this.pending.values()].map(({ id, session, threadId }) => ({ id, session, threadId }));
  }

  private remove(id: string): Pending | undefined {
    const waiting = this.pending.get(id);
    if (waiting === undefined) return undefined;
    clearTimeout(waiting.timer);
    this.pending.delete(id);
    this.emit();
    return waiting;
  }

  private emit(): void {
    try {
      this.onChange(this.list());
    } catch {
      // The question still waits in the side panel.
    }
  }
}
