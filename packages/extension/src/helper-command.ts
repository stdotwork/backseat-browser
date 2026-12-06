/**
 * The command the panel shows for installing the helper, which is the part of Backseat Browser that lives on the machine.
 * It works from any folder and installs for the current user only.
 *
 * ONE SWITCH: `HELPER_CHANNEL`. The product build uses npm; until the package is published, the build the owner tests
 * fetches the same packed helper from a GitHub prerelease with a small install script (`scripts/install-test-build.sh`
 * on macOS/Linux, `scripts/install-test-build.ps1` on Windows, both ending in the same `backseat-browser setup`).
 * Publishing means changing `'test'` to `'product'` here, nothing else.
 */
export const HELPER_CHANNEL = 'test' as 'test' | 'product';

export type Platform = 'windows' | 'macos' | 'linux';

export const PRODUCT_HELPER_COMMAND = 'npx backseat-browser@latest setup';
export const TEST_HELPER_COMMAND = 'curl -fsSL https://raw.githubusercontent.com/stdotwork/backseat-browser/main/scripts/install-test-build.sh | sh';
export const TEST_HELPER_COMMAND_WIN = 'irm https://raw.githubusercontent.com/stdotwork/backseat-browser/main/scripts/install-test-build.ps1 | iex';

/** Detects the host OS from a platform string or the browser's navigator properties. */
export function detectPlatform(platform?: string): Platform {
  const raw =
    platform ??
    (typeof navigator === 'undefined'
      ? ''
      : ((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || navigator.userAgent || ''));
  const lower = raw.toLowerCase();
  if (lower.includes('mac') || lower.includes('darwin')) return 'macos';
  if (lower.includes('win')) return 'windows';
  return 'linux';
}

export function helperCommandFor(platform: Platform = detectPlatform(), channel: 'test' | 'product' = HELPER_CHANNEL): string {
  if (channel === 'product') return PRODUCT_HELPER_COMMAND;
  return platform === 'windows' ? TEST_HELPER_COMMAND_WIN : TEST_HELPER_COMMAND;
}

export function helperTerminalName(platform: Platform = detectPlatform()): string {
  return platform === 'windows' ? 'PowerShell' : 'a terminal';
}

export const HELPER_COMMAND = helperCommandFor();

/** What the helper needs on the machine, as the panel says it. */
export const HELPER_REQUIREMENT = 'Needs Node.js 20 or newer.';
