import { actStepsText, cleanActSummary, plainName, type PromptNotice } from '@backseat-browser/protocol';

const MAX_TITLE_CHARS = 80;

/** Characters that can hide or reorder text on screen: controls, and the bidirectional and zero-width formatting marks. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** A page's own words, made safe to show in a thread: one line, no hidden characters, no quote marks, a fixed length. */
function plainText(value: string): string {
  // The title is set in curly quotes, as the action's names are; a quote mark of its own cannot end them.
  const text = value.replace(INVISIBLE, ' ').replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim();
  return text.length <= MAX_TITLE_CHARS ? text : `${text.slice(0, MAX_TITLE_CHARS - 1)}…`;
}

const ACTIONS: Record<PromptNotice['tool'], string> = {
  read: 'read',
  open: 'open',
  act: 'act on',
  run_js: 'run JavaScript on',
};

/**
 * What the agent asked to do, in the words of the side panel's prompt. It names the tab by title when the extension sent
 * one, because the tab need not be the one the owner is looking at. A tab the session may not read yet comes with no
 * title, so the agent's side learns nothing of it past its site: the question then sends the owner to the side panel's
 * card, which names the tab.
 */
export function elicitationMessage(prompt: PromptNotice): string {
  const target = plainText(prompt.url ?? prompt.origin);
  // A tab's title is cleaned as the side panel's card cleans it (`plainName`: no blank fillers, no quote look-alikes).
  const title = prompt.tab === undefined ? undefined : plainName(prompt.tab.title, MAX_TITLE_CHARS);
  const where = title === undefined || title === '' ? '' : ` in tab “${title}”`;
  const named = title === '' ? ' The Backseat Browser side panel names the tab.' : '';
  // An act names what it does (`click “Add to cart” on`), from the steps the server described, never the agent's text.
  const steps = prompt.tool === 'act' ? cleanActSummary(prompt.steps) : undefined;
  const action = steps === undefined || steps.length === 0 ? ACTIONS[prompt.tool] : `${actStepsText(steps, 'ask')} on`;
  return `Allow Backseat Browser to ${action} ${target}${where}?${named} Allow covers this one request only.`;
}

/**
 * Whether the client can show a form. A client that declares `elicitation` with no modes means forms only; one that
 * declares only `url` cannot.
 */
export function supportsFormElicitation(capability: { form?: unknown; url?: unknown } | undefined): boolean {
  return capability !== undefined && (capability.form !== undefined || capability.url === undefined);
}
