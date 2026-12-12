/**
 * The helper's version and what the Helper row says about it. The version arrives from the helper's `setup.status`, so it is
 * untrusted text: only a version in the release format is kept, and it is shown as plain text.
 */

/** The longest version kept, in characters. A real one (`12.345.6789-rc.10`) is well under this. */
const MAX_VERSION_LENGTH = 32;

/** `1.2.3` or `1.2.3-rc.1`, the format `scripts/set-version.mjs` writes: three numbers, then optionally a dash and dot-separated words. */
const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

/** The text the Helper row shows when the helper is older than the extension: the same words the panel uses for a refused older helper. */
export const HELPER_OLDER_TEXT = 'The helper on this machine is older than this extension. Run this to update it:';
/** The text the Helper row shows when the extension is older than the helper. */
export const EXTENSION_OLDER_TEXT = 'This extension is older than the helper. Reload Backseat Browser on your browser’s extensions page, or update it.';

/** The version as the helper reported it, or undefined when it is missing or not a version in the release format. */
export function cleanHelperVersion(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= MAX_VERSION_LENGTH && VERSION.test(value) ? value : undefined;
}

/** The numbers of a version, ignoring any dash and what follows (a prerelease counts as its release). Undefined when the text is not a version. */
function numbersOf(value: string): number[] | undefined {
  const numeric = value.replace(/-.*$/, '');
  return /^\d{1,9}(\.\d{1,9}){0,3}$/.test(numeric) ? numeric.split('.').map(Number) : undefined;
}

/** How the helper's version stands against the extension's: `unknown` when either is missing or not a version. */
export type HelperAge = 'older' | 'same' | 'newer' | 'unknown';

export function helperAge(helperVersion: unknown, extensionVersion: string | undefined): HelperAge {
  const helper = cleanHelperVersion(helperVersion);
  const extension = extensionVersion === undefined || extensionVersion.length > MAX_VERSION_LENGTH ? undefined : numbersOf(extensionVersion);
  const mine = helper === undefined ? undefined : numbersOf(helper);
  if (mine === undefined || extension === undefined) return 'unknown';
  for (let index = 0; index < Math.max(mine.length, extension.length); index += 1) {
    const difference = (mine[index] ?? 0) - (extension[index] ?? 0);
    if (difference !== 0) return difference < 0 ? 'older' : 'newer';
  }
  return 'same';
}

/** What the Helper row says about a connected helper. `command`: show the setup command under it. */
export interface HelperVersionNote {
  text: string;
  command: boolean;
}

/**
 * The Helper row's text for a connected helper. The helper works in every case, so none of these is an error: an older helper
 * gets the update command, a newer one points to the extension, and a missing or unreadable version leaves the plain "Running".
 */
export function helperVersionNote(helperVersion: unknown, extensionVersion: string | undefined): HelperVersionNote {
  const version = cleanHelperVersion(helperVersion);
  if (version === undefined) return { text: 'Running', command: false };
  const running = `Running, version ${version}`;
  const age = helperAge(version, extensionVersion);
  if (age === 'older') return { text: `${running}. ${HELPER_OLDER_TEXT}`, command: true };
  if (age === 'newer') return { text: `${running}. ${EXTENSION_OLDER_TEXT}`, command: false };
  return { text: running, command: false };
}

/** This extension's version: the manifest's, which is the numeric part only for a prerelease. Undefined where there is no extension API. */
export function extensionVersion(): string | undefined {
  try {
    return chrome.runtime.getManifest().version;
  } catch {
    return undefined;
  }
}
