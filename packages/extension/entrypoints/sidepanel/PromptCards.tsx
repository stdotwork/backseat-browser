/*
 * The browser permission cards, in the one approval card (`Approval.tsx`). Safeguards kept from Backseat Browser's permission
 * policy: the answers say exactly what they grant (`promptChoices`), answers stay disabled for 500 ms when a card
 * appears and whenever rows shift (the screen's `ApprovalStack`), cards are keyed so they never swap under the pointer,
 * and a card never takes focus, so no key press meant for the composer can answer it.
 *
 * A request for a value only the owner enters (`fill` with `secret`) is drawn in the same list, after the prompts, with a
 * masked input. Its value goes to the service worker, which types it into the page, and to nothing else.
 *
 * A question whether a session is the T3 thread whose claim code it presented (where no thread can be proven) comes last.
 * Only this panel answers it (`panel.confirmThread`); it takes no keys, so it is answered by click only.
 */
import type { ToolSession } from '@backseat-browser/protocol';
import { useState, type ReactNode } from 'react';

import type { PermissionPrompt } from '../../src/permissions';
import type { SecretRequest } from '../../src/secret-fill';
import type { ThreadConfirm } from '../../src/thread-confirm';
import { ApprovalCard } from './Approval';
import { askerOf, promptApproval, secretApproval, threadConfirmApproval, type Asker } from './approval-model';
import { panel } from './lib/api';

const showTab = (tabId: number): void => {
  void chrome.tabs
    .update(tabId, { active: true })
    .then(async (tab) => {
      if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
    })
    .catch(() => undefined);
};

/** A browser prompt's id in its screen's `ApprovalStack`. */
export const promptCardId = (promptId: string): string => `prompt:${promptId}`;

/** A request for an owner-entered value's id in its screen's `ApprovalStack`. It takes no keys from the stack. */
export const secretCardId = (requestId: string): string => `secret:${requestId}`;

/** A question whether a session is a T3 thread's id in its screen's `ApprovalStack`. It takes no keys from the stack. */
export const confirmCardId = (confirmId: string): string => `confirm:${confirmId}`;

/** Every card of the list in its order, for a screen's `ApprovalStack`. */
export const ownerCardIds = (live: { prompts: PermissionPrompt[]; secrets: SecretRequest[]; confirms: ThreadConfirm[] }): string[] => [
  ...live.prompts.map((prompt) => promptCardId(prompt.id)),
  ...live.secrets.map((request) => secretCardId(request.id)),
  ...live.confirms.map((confirm) => confirmCardId(confirm.id)),
];

export function PromptCards({
  prompts,
  secrets = [],
  confirms = [],
  threadTitle,
  currentTabId,
  askerName,
  onManageSites,
  overlay = false,
}: {
  prompts: PermissionPrompt[];
  secrets?: SecretRequest[] | undefined;
  confirms?: ThreadConfirm[] | undefined;
  /** A T3 thread's title, as the panel knows it. */
  threadTitle?: ((threadId: string) => string | undefined) | undefined;
  currentTabId?: number | undefined;
  askerName?: ((session: ToolSession) => Asker) | undefined;
  onManageSites?: (() => void) | undefined;
  /** Floats over the screen above the composer instead of taking room from it (the new-thread screen). */
  overlay?: boolean;
}): ReactNode {
  if (prompts.length === 0 && secrets.length === 0 && confirms.length === 0) return null;
  return (
    <ul className={overlay ? 'prompt-list overlay' : 'prompt-list'} aria-label="Pending permission prompts">
      {prompts.map((prompt) => {
        const tab = prompt.tab;
        const here = currentTabId === undefined || tab === undefined || tab.id === currentTabId;
        return (
          <li key={prompt.id} className="prompt-card" data-prompt-id={prompt.id} data-tab-id={tab?.id}>
            <ApprovalCard
              id={promptCardId(prompt.id)}
              model={promptApproval(prompt, askerName?.(prompt.session) ?? askerOf(prompt.session.name))}
              presentation="dock"
              onDecide={async (decision) => {
                await panel({ type: 'panel.decide', promptId: prompt.id, decision });
              }}
              onGoToTab={here || tab === undefined ? undefined : () => showTab(tab.id)}
              onManage={onManageSites === undefined ? undefined : { label: 'Manage sites', run: onManageSites }}
              data={{ 'data-here': here ? 'true' : 'false' }}
            />
          </li>
        );
      })}
      {secrets.map((request) => {
        const here = currentTabId === undefined || request.tab.id === currentTabId;
        return (
          <li key={request.id} className="prompt-card" data-secret-id={request.id} data-tab-id={request.tab.id}>
            <SecretCard request={request} asker={askerName?.(request.session) ?? askerOf(request.session.name)} onGoToTab={here ? undefined : () => showTab(request.tab.id)} here={here} />
          </li>
        );
      })}
      {confirms.map((confirm) => (
        <li key={confirm.id} className="prompt-card" data-confirm-id={confirm.id}>
          <ApprovalCard
            id={confirmCardId(confirm.id)}
            // The session's own client name and short id: the question is whether it is the thread, so no thread's title
            // names it, and no mapping makes a client that calls itself `claude-code` look like the panel vouches for it.
            model={threadConfirmApproval(confirm, threadTitle?.(confirm.threadId))}
            presentation="dock"
            onDecide={async (decision) => {
              await panel({ type: 'panel.confirmThread', id: confirm.id, decision });
            }}
          />
        </li>
      ))}
    </ul>
  );
}

function SecretCard({ request, asker, onGoToTab, here }: { request: SecretRequest; asker: Asker; onGoToTab: (() => void) | undefined; here: boolean }): ReactNode {
  // The value lives only in this card's state: nothing stores it, and it goes with the card.
  const [value, setValue] = useState('');
  return (
    <ApprovalCard
      id={secretCardId(request.id)}
      model={secretApproval(request, asker)}
      presentation="dock"
      secret={{ label: 'Value', value, onChange: setValue }}
      onDecide={async (decision) => {
        if (decision === 'fill') await panel({ type: 'panel.secretFill', requestId: request.id, value });
        else await panel({ type: 'panel.secretDecline', requestId: request.id });
        setValue('');
      }}
      onGoToTab={onGoToTab}
      data={{ 'data-here': here ? 'true' : 'false' }}
    />
  );
}
