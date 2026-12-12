import { isolate, plainName } from '@backseat-browser/protocol';

/**
 * What a tab chip names: the tab, or a group of tabs by its title (cleaned and cut to 50 characters, as its group's
 * title is built in `groupTitle`) and their count. A group's title can be an agent's chosen name, and the chip's text
 * has no `<bdi>`, so each ` · ` part of the title is in its own bidirectional isolate (the cleaning drops the one
 * `groupTitle` put there): right-to-left letters in the name then cannot reorder the session id or the count.
 */
export function tabChipName(count: number, group: string | undefined, title: string): string {
  if (count <= 1) return title || 'Current tab';
  const name = plainName(group ?? '', 50)
    .split(' · ')
    .filter((part) => part !== '')
    .map(isolate)
    .join(' · ');
  return `${name || 'Tab group'} · ${count} tabs`;
}
