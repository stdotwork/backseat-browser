/*
 * The browser permission cards, in the one approval card (`Approval.tsx`). Safeguards kept from Backseat Browser's permission
 * policy: the answers say exactly what they grant (`promptChoices`), answers stay disabled for 500 ms when a card
 * appears and whenever rows shift (the screen's `ApprovalStack`), cards are keyed so they never swap under the pointer,
 * and a card never takes focus, so no key press meant for the composer can answer it.
 *
 * A request for a value only the owner enters (`fill` with `secret`) is drawn in the same list, after the prompts, with a
 * masked input. Its value goes to the service worker, which types it into the page, and to nothing else.
 */
import type { ToolSession } from '@backseat-browser/protocol';
import { useState, type ReactNode } from 'react';

import type { PermissionPrompt } from '../../src/permissions';
import type { SecretRequest } from '../../src/secret-fill';
import { ApprovalCard } from './Approval';
import { askerOf, promptApproval, secretApproval, type Asker } from './approval-model';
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

export function PromptCards({
  prompts,
  secrets = [],
  currentTabId,
  askerName,
  onManageSites,
  overlay = false,
}: {
  prompts: PermissionPrompt[];
  secrets?: SecretRequest[] | undefined;
  currentTabId?: number | undefined;
  askerName?: ((session: ToolSession) => Asker) | undefined;
  onManageSites?: (() => void) | undefined;
  /** Floats over the screen above the composer instead of taking room from it (the new-thread screen). */
  overlay?: boolean;
}): ReactNode {
  if (prompts.length === 0 && secrets.length === 0) return null;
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
