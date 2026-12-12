import { isolate, plainName } from '@backseat-browser/protocol';

/**
 * What a tab chip names: the tab, or a group of tabs by its title (cleaned and cut to 50 characters, as its group's
 * title is built in `groupTitle`) and their count. A group's title can be an agent's chosen name, and the chip's text
 * has no `<bdi>`, so the title is in a bidirectional isolate (the cleaning drops the one `groupTitle` put there).
 */
export function tabChipName(count: number, group: string | undefined, title: string): string {
  return count > 1 ? `${isolate(plainName(group ?? '', 50)) || 'Tab group'} · ${count} tabs` : title || 'Current tab';
}
