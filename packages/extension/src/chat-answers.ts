/**
 * Whether an answer given in the agent's own chat counts. The owner's choice, in Settings → General, kept in
 * `chrome.storage.local`: absent or `true` means it counts (an Allow in the agent's app is taken as the owner's);
 * anything else, `false` as the panel writes it, means prompts are answered only in the side panel.
 */
export const CHAT_ANSWERS_SETTING_KEY = 'prompts.answerInChat';

/** Said to the agent's app when its answer is refused because the owner turned chat answers off. */
export const CHAT_ANSWERS_OFF = "Answering permission requests in the agent's chat is turned off. The owner answers them in the Backseat Browser side panel.";

/**
 * Read each time it is needed, never kept, so a change in Settings takes effect for the next prompt and the next answer.
 * When the setting cannot be read, chat answers do not count: the card in the side panel still works.
 */
export async function chatAnswersAllowed(): Promise<boolean> {
  try {
    const stored = await chrome.storage.local.get(CHAT_ANSWERS_SETTING_KEY);
    const value = stored[CHAT_ANSWERS_SETTING_KEY];
    return value === undefined || value === true;
  } catch {
    return false;
  }
}
