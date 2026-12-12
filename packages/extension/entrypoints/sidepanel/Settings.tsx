import { Check, ChevronDown, Copy, Download, Moon, MoreHorizontal, Paintbrush, Pencil, Plus, Sun, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AGENTS_MD_TIP } from '@backseat-browser/protocol';

import { CHAT_ANSWERS_SETTING_KEY } from '../../src/chat-answers';
import type { SitePermission } from '../../src/permissions';
import { NOTIFY_SETTING_KEY } from '../../src/prompt-notify';
import {
  createVividThemeColors,
  getThemeColorsForMode,
  parseThemeFile,
  serializeThemeFile,
  singleAppearanceOf,
  THEME_COLOR_ROLES,
  themeColorToHex,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
} from '../../src/t3/theme-palette';
import { agentStatus } from './lib/agent-status';
import { errorText, panel } from './lib/api';
import { DEFAULT_PROJECT_KEY, LAST_PROJECT, NO_PROJECT, pickableProjects } from './lib/new-thread';
import { refreshPanel, useFreshSetup, useStored, type LiveState } from './lib/store';
import { t3, type T3State } from './lib/t3-client';
import { currentPalette, freeThemeName, importCustomTheme, previewTheme, removeCustomTheme, saveCustomTheme, setScheme, setTheme, STOCK_THEME, useAppearance, type SchemeChoice } from './lib/theme';
import { SITE_CHOICES, siteStatus } from './prompt-choices';
import { AgentRow, HelperStep, T3Row } from './Setup';
import { ApprovalStack } from './Approval';
import { askerName, threadTitleOf, Bar, CloseButton } from './Frame';
import { ownerCardIds, promptCardId, PromptCards } from './PromptCards';
import { CopyButton, ICON, IconButton, timeAgo, useDismiss } from './ui';

export type SettingsTab = 'general' | 'sites';

/** Intercepts Escape while a sheet is open so it closes the sheet rather than all of Settings. */
function useSheetEscape(onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);
}

/** A sheet's bar: the panel's one bar, with the sheet's place under Settings and Close, as T3's dialogs have. */
function SheetHead({ title, onClose }: { title: string; onClose: () => void }): ReactNode {
  return <Bar crumbs={['Settings', title]} actions={<CloseButton label="Close" onClick={onClose} />} />;
}

function Orb({ colors }: { colors: ThemeColors | null }): ReactNode {
  if (colors === null) return <span className="theme-orb empty" />;
  return <span className="theme-orb" style={{ background: `radial-gradient(circle at 32% 28%, ${colors.surfaceRaised}, ${colors.canvas} 48%, ${colors.accent} 130%)` }} />;
}

/**
 * One mode of a theme being edited: its two seed colours, and every colour set by hand or carried over. `base` is the
 * theme the mode started from: until the owner picks a new Canvas or Accent, the mode is exactly that theme (so the sheet
 * opens looking like the panel does); picking either makes the other colours from the two seeds, as before.
 */
interface ModeDraft {
  canvas: string;
  accent: string;
  overrides: Partial<Record<ThemeColorRole, string>>;
  base?: ThemeColors;
}

const generated = (mode: ThemeAppearance, canvas: string, accent: string): ThemeColors => {
  const vivid = createVividThemeColors(mode, canvas, accent);
  // The send button and other solid actions follow the accent the owner picked.
  return { ...vivid, messageAction: vivid.accent, messageActionForeground: vivid.accentForeground, messageActionHover: vivid.accent };
};

/** Starts from a theme's real colours: whatever differs from what its seeds would generate stays as an override. */
function draftFrom(colors: ThemeColors, mode: ThemeAppearance): ModeDraft {
  const canvas = themeColorToHex(colors.canvas) ?? '#ffffff';
  const accent = themeColorToHex(colors.accent) ?? '#5b5bd6';
  const seeded = generated(mode, canvas, accent);
  const overrides: Partial<Record<ThemeColorRole, string>> = {};
  for (const role of THEME_COLOR_ROLES) if (colors[role] !== seeded[role]) overrides[role] = colors[role];
  return { canvas, accent, overrides };
}

/** A new mode: the theme in use when that mode has colours, else T3 Code's own. */
const startDraft = (mode: ThemeAppearance): ModeDraft => {
  const colors = getThemeColorsForMode(currentPalette().theme, mode) ?? getThemeColorsForMode(STOCK_THEME, mode) ?? STOCK_THEME.colors;
  return { canvas: themeColorToHex(colors.canvas) ?? '#ffffff', accent: themeColorToHex(colors.accent) ?? '#5b5bd6', overrides: {}, base: colors };
};

const draftColors = (mode: ThemeAppearance, draft: ModeDraft): ThemeColors => ({ ...(draft.base ?? generated(mode, draft.canvas, draft.accent)), ...draft.overrides });

function ThemeEditor({ start, editing, onClose }: { start: ThemeDefinition | undefined; editing: boolean; onClose: () => void }): ReactNode {
  const [name, setName] = useState(start === undefined ? 'My theme' : editing ? start.label : `${start.label} copy`);
  // It opens on the scheme the panel is drawn in now, not on whatever an earlier preview left on the page.
  const startMode = (start === undefined ? undefined : singleAppearanceOf(start)) ?? currentPalette().appearance;
  const [appearance, setAppearance] = useState<ThemeAppearance>(startMode);
  const [both, setBoth] = useState(start !== undefined && singleAppearanceOf(start) === null);
  const [drafts, setDrafts] = useState<Partial<Record<ThemeAppearance, ModeDraft>>>(() => {
    if (start === undefined) return { [startMode]: startDraft(startMode) };
    const out: Partial<Record<ThemeAppearance, ModeDraft>> = {};
    for (const mode of ['light', 'dark'] as const) {
      const colors = getThemeColorsForMode(start, mode);
      if (colors !== null) out[mode] = draftFrom(colors, mode);
    }
    return out;
  });
  const [css, setCss] = useState(start?.css ?? '');
  const [showAll, setShowAll] = useState(false);
  const draft = drafts[appearance] ?? startDraft(appearance);
  const { canvas, accent, overrides } = draft;
  // Picking a new Canvas or Accent makes the colours from the seeds again, so the mode no longer carries its starting theme.
  const update = (patch: Partial<ModeDraft>): void =>
    setDrafts((current) => {
      const { base, ...rest } = current[appearance] ?? startDraft(appearance);
      const seeds = patch.canvas !== undefined || patch.accent !== undefined;
      return { ...current, [appearance]: { ...rest, ...(seeds || base === undefined ? {} : { base }), ...patch } };
    });
  const colorsOf = (mode: ThemeAppearance): ThemeColors => draftColors(mode, drafts[mode] ?? startDraft(mode));
  const colors = useMemo<ThemeColors>(() => draftColors(appearance, draft), [appearance, draft]);
  useEffect(() => {
    previewTheme({ colors, appearance, ...(css === '' ? {} : { css }) });
  }, [colors, appearance, css]);
  useEffect(() => () => previewTheme(), []);
  useSheetEscape(onClose);
  const save = (): void => {
    const { id, label } = freeThemeName(name, editing ? start?.id : undefined);
    const main: ThemeAppearance = both ? 'light' : appearance;
    const other: ThemeAppearance = main === 'light' ? 'dark' : 'light';
    saveCustomTheme({ id, label, appearance: main, colors: colorsOf(main), ...(both ? { variants: { [other]: colorsOf(other) } } : {}), ...(css === '' ? {} : { css }) });
    onClose();
  };
  const heading = editing ? 'Edit theme' : start === undefined ? 'Create theme' : 'Duplicate theme';
  return (
    <div className="sheet" role="dialog" aria-label={heading}>
      <SheetHead title={heading} onClose={onClose} />
      <div className="sheet-body">
        <label className="field">
          Name
          <input value={name} maxLength={48} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="segmented wide" role="radiogroup" aria-label="Appearance">
          {(['light', 'dark'] as const).map((value) => (
            <button
              type="button"
              role="radio"
              aria-checked={appearance === value}
              key={value}
              className={appearance === value ? 'active' : ''}
              onClick={() => {
                setAppearance(value);
                // T3's generator takes light or dark from the canvas, so each mode keeps its own colours.
                setDrafts((current) => (current[value] !== undefined ? current : { ...current, [value]: startDraft(value) }));
              }}
            >
              {value === 'light' ? <Sun size={ICON.xs} /> : <Moon size={ICON.xs} />} {value === 'light' ? 'Light' : 'Dark'}
            </button>
          ))}
        </div>
        <label className="check-field">
          <input type="checkbox" checked={both} onChange={(event) => setBoth(event.target.checked)} />
          Save both light and dark
        </label>
        <div className="color-pair">
          <label className="color-field">
            <input type="color" value={canvas} onChange={(event) => update({ canvas: event.target.value })} />
            Canvas
          </label>
          <label className="color-field">
            <input type="color" value={accent} onChange={(event) => update({ accent: event.target.value })} />
            Accent
          </label>
        </div>
        <button type="button" className="link-btn" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Hide' : 'Edit'} all {THEME_COLOR_ROLES.length} colors
        </button>
        {showAll ? (
          <div className="role-grid">
            {THEME_COLOR_ROLES.map((role) => (
              <label className="color-field small" key={role}>
                <input type="color" value={themeColorToHex(colors[role]) ?? '#000000'} onChange={(event) => update({ overrides: { ...overrides, [role]: event.target.value } })} />
                {role}
              </label>
            ))}
            {Object.keys(overrides).length === 0 ? null : (
              <button type="button" className="link-btn role-reset" onClick={() => update({ overrides: {} })}>
                Reset to colors made from Canvas and Accent
              </button>
            )}
          </div>
        ) : null}
        <label className="field">
          Custom CSS
          <textarea rows={5} spellCheck={false} placeholder={'[data-user-message-bubble] { border-radius: 8px; }'} value={css} onChange={(event) => setCss(event.target.value)} />
          <small>Rules that load remote files are removed.</small>
        </label>
      </div>
      <footer className="sheet-foot">
        <button type="button" className="row-btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary-btn" onClick={save}>
          Save theme
        </button>
      </footer>
    </div>
  );
}

function ThemeImport({ onClose }: { onClose: () => void }): ReactNode {
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  useSheetEscape(onClose);
  const add = (raw: string): void => {
    try {
      importCustomTheme(parseThemeFile(JSON.parse(raw)));
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <div className="sheet" role="dialog" aria-label="Add theme">
      <SheetHead title="Add theme" onClose={onClose} />
      <div className="sheet-body">
        <p className="muted-line">Import a theme file exported from T3 Code or Backseat Browser.</p>
        <input
          ref={file}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const picked = event.target.files?.[0];
            event.target.value = '';
            void picked?.text().then(add);
          }}
        />
        <button type="button" className="row-btn wide" onClick={() => file.current?.click()}>
          <Download size={ICON.sm} aria-hidden="true" /> Choose a file
        </button>
        <label className="field">
          Or paste its JSON
          <textarea rows={9} spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        {error === undefined ? null : <p className="error-line">{error}</p>}
      </div>
      <footer className="sheet-foot">
        <button type="button" className="row-btn" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary-btn" disabled={text.trim() === ''} onClick={() => add(text)}>
          Add theme
        </button>
      </footer>
    </div>
  );
}

const SCHEMES: Array<{ id: SchemeChoice; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

/** A theme's light and dark swatches side by side, as in the theme menu and on its trigger. */
function Swatches({ theme }: { theme: ThemeDefinition | undefined }): ReactNode {
  return (
    <span className="theme-orbs" aria-hidden="true">
      <Orb colors={theme === undefined ? null : getThemeColorsForMode(theme, 'light')} />
      <Orb colors={theme === undefined ? null : getThemeColorsForMode(theme, 'dark')} />
    </span>
  );
}

function exportTheme(theme: ThemeDefinition): void {
  const url = URL.createObjectURL(new Blob([serializeThemeFile(theme)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${theme.id}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Appearance(): ReactNode {
  const appearance = useAppearance();
  const [sheet, setSheet] = useState<{ kind: 'create'; from?: ThemeDefinition; editing?: boolean } | { kind: 'add' }>();
  const [open, setOpen] = useState<'themes' | 'actions'>();
  const themesBox = useRef<HTMLDivElement>(null);
  const actionsBox = useRef<HTMLDivElement>(null);
  useDismiss(themesBox, open === 'themes', () => setOpen(undefined));
  useDismiss(actionsBox, open === 'actions', () => setOpen(undefined));
  const custom = new Set(appearance.custom.map((theme) => theme.id));
  // The owner's own themes come first, so one just made or imported is at the top of the menu.
  const themes = [...appearance.themes].sort((left, right) => Number(custom.has(right.id)) - Number(custom.has(left.id)));
  const activeTheme = appearance.themes.find((theme) => theme.id === appearance.activeId);
  const only = activeTheme === undefined ? null : singleAppearanceOf(activeTheme);
  const wanted = appearance.scheme === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : appearance.scheme;
  const schemeMiss = only !== null && wanted !== only;
  const current = activeTheme?.label ?? STOCK_THEME.label;
  const act = (run: () => void): void => {
    setOpen(undefined);
    run();
  };
  return (
    <div className="settings-page">
      <h3>Appearance</h3>
      <div className="setting-row">
        <span className="setting-text">Color scheme</span>
        <div className="segmented" role="radiogroup" aria-label="Color scheme">
          {SCHEMES.map((scheme) => (
            <button type="button" role="radio" key={scheme.id} aria-checked={appearance.scheme === scheme.id} className={appearance.scheme === scheme.id ? 'active' : ''} onClick={() => setScheme(scheme.id)}>
              {scheme.label}
            </button>
          ))}
        </div>
      </div>
      {schemeMiss && activeTheme !== undefined ? <p className="muted-line">{activeTheme.label} has only a {only} version, so it stays {only}.</p> : null}
      <div className="setting-row theme-row">
        <span className="setting-text">Theme</span>
        <span className="theme-controls">
          <div className="picker" ref={themesBox}>
            <button type="button" className="row-btn theme-trigger" aria-haspopup="listbox" aria-expanded={open === 'themes'} aria-label={`Theme: ${current}`} onClick={() => setOpen(open === 'themes' ? undefined : 'themes')}>
              <Swatches theme={activeTheme} />
              <span className="setting-value">{current}</span>
              <ChevronDown size={ICON.xs} aria-hidden="true" />
            </button>
            {open === 'themes' ? (
              <div className="popover setting-popover theme-popover">
                <div className="theme-options" role="listbox" aria-label="Theme">
                  {themes.map((theme) => {
                    const active = appearance.activeId === theme.id;
                    const single = singleAppearanceOf(theme);
                    return (
                      <button type="button" role="option" key={theme.id} data-theme-id={theme.id} aria-selected={active} className={active ? 'model-row active' : 'model-row'} onClick={() => act(() => setTheme(theme.id))}>
                        <Swatches theme={theme} />
                        <span className="project-name">{theme.label}</span>
                        {single === null ? null : <small className="theme-only">{single === 'dark' ? 'Dark only' : 'Light only'}</small>}
                        {active ? <Check size={ICON.sm} className="row-check" aria-hidden="true" /> : null}
                      </button>
                    );
                  })}
                </div>
                <div className="picker-divider" />
                <button type="button" className="model-row add" onClick={() => act(() => setSheet({ kind: 'create' }))}>
                  <Paintbrush size={ICON.sm} aria-hidden="true" /> Create theme
                </button>
                <button type="button" className="model-row add" onClick={() => act(() => setSheet({ kind: 'add' }))}>
                  <Plus size={ICON.sm} aria-hidden="true" /> Add theme
                </button>
              </div>
            ) : null}
          </div>
          {activeTheme === undefined ? null : (
            <div className="picker" ref={actionsBox}>
              <IconButton label={`Theme actions for ${activeTheme.label}`} aria-haspopup="menu" aria-expanded={open === 'actions'} onClick={() => setOpen(open === 'actions' ? undefined : 'actions')}>
                <MoreHorizontal size={ICON.md} />
              </IconButton>
              {open === 'actions' ? (
                <div className="popover setting-popover" role="menu" aria-label={`Theme actions for ${activeTheme.label}`}>
                  {custom.has(activeTheme.id) ? (
                    <button type="button" role="menuitem" className="model-row" onClick={() => act(() => setSheet({ kind: 'create', from: activeTheme, editing: true }))}>
                      <Pencil size={ICON.sm} aria-hidden="true" /> Edit {activeTheme.label}
                    </button>
                  ) : null}
                  <button type="button" role="menuitem" className="model-row" onClick={() => act(() => setSheet({ kind: 'create', from: activeTheme }))}>
                    <Copy size={ICON.sm} aria-hidden="true" /> Duplicate {activeTheme.label}
                  </button>
                  <button type="button" role="menuitem" className="model-row" onClick={() => act(() => exportTheme(activeTheme))}>
                    <Download size={ICON.sm} aria-hidden="true" /> Export {activeTheme.label}
                  </button>
                  {custom.has(activeTheme.id) ? (
                    <button type="button" role="menuitem" className="model-row" onClick={() => act(() => removeCustomTheme(activeTheme.id))}>
                      <Trash2 size={ICON.sm} aria-hidden="true" /> Remove {activeTheme.label}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </span>
      </div>
      {sheet?.kind === 'create' ? <ThemeEditor start={sheet.from} editing={sheet.editing === true} onClose={() => setSheet(undefined)} /> : null}
      {sheet?.kind === 'add' ? <ThemeImport onClose={() => setSheet(undefined)} /> : null}
    </div>
  );
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

const TOOL_WORDS: Record<string, string> = { read: 'Read', open: 'Opened', act: 'Acted on', run_js: 'Ran JavaScript on' };

function Sites({ live, state }: { live: LiveState; state: T3State }): ReactNode {
  const [error, setError] = useState<string>();
  const set = async (origin: string, setting: SitePermission): Promise<void> => {
    setError(undefined);
    try {
      await panel({ type: 'panel.setSite', origin, setting });
      await refreshPanel();
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  const currentOrigin = (() => {
    try {
      return live.currentTab === undefined ? undefined : new URL(live.currentTab.url).origin;
    } catch {
      return undefined;
    }
  })();
  // A site left on "ask" is the same as one never seen, so only this tab's site and real grants are listed.
  const rows = live.sites
    .filter((site) => site.setting !== 'ask' || site.origin === currentOrigin)
    .sort((left, right) => Number(right.origin === currentOrigin) - Number(left.origin === currentOrigin));
  const recent = [...live.autoAllowed].reverse().slice(0, 5);
  return (
    <div className="settings-page">
      <h3>Site permissions</h3>
      <p className="muted-line">{state.status === 'ready' ? 'T3 threads in Full access are not asked. Everyone else asks first, unless a site is set here.' : 'Agents ask first, unless a site is set here.'}</p>
      {error === undefined ? null : <p className="error-line">{error}</p>}
      <ul id="site-permissions" className="site-list">
        {rows.map((site) => (
          <li key={site.origin}>
            <span className="site-name">
              <strong>{site.origin}</strong>
              {site.origin === currentOrigin ? <span className="site-here">This tab</span> : null}
            </span>
            <small>{siteStatus(site.setting)}</small>
            <div className="segmented wide" role="radiogroup" aria-label={`What agents may do on ${site.origin}`}>
              {SITE_CHOICES.map((choice) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={site.setting === choice.setting}
                  aria-label={choice.label}
                  title={choice.label}
                  key={choice.setting}
                  className={site.setting === choice.setting ? 'active' : ''}
                  onClick={() => void set(site.origin, choice.setting)}
                >
                  {choice.short}
                </button>
              ))}
            </div>
          </li>
        ))}
        {rows.length === 0 ? <li className="muted-line">No sites set. They appear here when you allow one.</li> : null}
      </ul>
      {recent.length === 0 ? null : (
        <>
          <h3>Recently allowed by Full access</h3>
          <ul className="auto-list">
            {recent.map((entry, index) => (
              <li key={`${entry.at}-${entry.tabId}-${entry.tool}-${index}`}>
                <span>
                  {TOOL_WORDS[entry.tool] ?? entry.tool} <strong>{hostOf(entry.origin)}</strong>
                </span>
                <time>{timeAgo(entry.at)}</time>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function FreshSetup(): ReactNode {
  useFreshSetup();
  return null;
}

function removeCommandFor(id: string): string {
  if (id === 'claude') return 'claude mcp remove -s user backseat-browser';
  if (id === 'codex') return 'codex mcp remove backseat-browser';
  return `backseat-browser uninstall --${id}`;
}

function ManualMcpConfig({ server }: { server?: { command: string; args: string[] } | undefined }): ReactNode {
  const entry = server ?? { command: 'backseat-browser', args: ['mcp'] };
  const snippet = JSON.stringify(
    {
      mcpServers: {
        'backseat-browser': {
          command: entry.command,
          args: entry.args,
        },
      },
    },
    null,
    2,
  );
  return (
    <div className="manual-config">
      <div className="manual-config-head">
        <span>Use with any MCP client</span>
        <CopyButton text={snippet} label="Copy MCP config" />
      </div>
      <pre className="manual-snippet">{snippet}</pre>
      <div className="manual-config-head">
        <span>Optional AGENTS.md tip</span>
        <CopyButton text={AGENTS_MD_TIP} label="Copy AGENTS.md tip" />
      </div>
      <p className="manual-tip">{AGENTS_MD_TIP}</p>
    </div>
  );
}

function Connections({ live, state, startOpen }: { live: LiveState; state: T3State; startOpen: boolean }): ReactNode {
  const [open, setOpen] = useState(startOpen);
  const detected = (live.setup?.agents ?? []).filter((agent) => agent.found || agent.registered);
  const registeredAgents = detected.filter((agent) => agent.registered);
  // Each agent's own command: `backseat-browser uninstall` without a flag also removes the helper, which the panel needs.
  const registered = registeredAgents.map((agent) => removeCommandFor(agent.id));
  const summaryParts: string[] = [live.helper.connected ? 'Helper connected' : 'Helper not connected'];
  if (live.setup !== undefined) {
    const recordsConnections = live.setup.recordsConnections === true;
    const ready = registeredAgents.filter((agent) => agentStatus(agent, agent.id, recordsConnections).ready).length;
    if (ready > 0) {
      summaryParts.push(`${ready} ${ready === 1 ? 'agent' : 'agents'} ready`);
    } else if (registeredAgents.length > 0) {
      summaryParts.push(`${registeredAgents.length} ${registeredAgents.length === 1 ? 'agent' : 'agents'} added`);
    } else if (detected.length > 0) {
      summaryParts.push(`${detected.length} ${detected.length === 1 ? 'agent' : 'agents'} found`);
    }
  }
  if (state.status === 'ready') summaryParts.push('T3 Code connected');
  else if (live.setup?.t3.state === 'running') summaryParts.push('T3 Code running');
  else if (live.setup?.t3.state === 'stopped') summaryParts.push('T3 Code stopped');
  const summary = summaryParts.join(' · ');
  return (
    <section className="disclosure">
      <button type="button" className="disclosure-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>
          Connections
          <small>{summary}</small>
        </span>
        <ChevronDown size={ICON.sm} className={open ? 'disclosure-chev open' : 'disclosure-chev'} aria-hidden="true" />
      </button>
      {open ? (
        <div className="disclosure-body">
          <FreshSetup />
          <h3>Helper</h3>
          <HelperStep live={live} icon={false} />
          <h3>Your own agents</h3>
          {live.setup === undefined ? (
            <p className="muted-line">Waiting for the helper</p>
          ) : detected.length === 0 ? (
            <p className="muted-line">No supported agents detected on this machine.</p>
          ) : (
            detected.map((agent) => <AgentRow key={agent.id} id={agent.id} live={live} />)
          )}
          {registered.length === 0 ? null : (
            <p className="muted-line">
              To take the browser tools out again, run {registered.map((command, index) => (
                <span key={command}>
                  {index === 0 ? '' : ' or '}
                  <code>{command}</code>
                </span>
              ))}
              .
            </p>
          )}
          <ManualMcpConfig server={live.setup?.server} />
          <h3>T3 Code</h3>
          <T3Row live={live} state={state} />
          {state.status === 'off' ? null : (
            <button type="button" className="link-btn danger" onClick={() => void t3.disconnect(() => panel({ type: 'panel.t3Unpair' }))}>
              Disconnect from T3 Code
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}

/** Whether a prompt that waits while no panel is in view shows a system notification. On unless the owner turns it off. */
function NotifyWhenWaiting(): ReactNode {
  const [on, setOn] = useStored<boolean>(NOTIFY_SETTING_KEY, true);
  return (
    <label className="setting-row">
      <span className="setting-text">
        Notify me when an agent is waiting
        <small>A system notification when an agent asks and no side panel is in view</small>
      </span>
      <span className="check-field">
        <input type="checkbox" checked={on !== false} onChange={(event) => setOn(event.target.checked)} />
      </span>
    </label>
  );
}

/** Whether an Allow or Decline given in the agent's own app answers a prompt. On unless the owner turns it off. */
function AnswerInChat(): ReactNode {
  const [on, setOn] = useStored<boolean>(CHAT_ANSWERS_SETTING_KEY, true);
  return (
    <label className="setting-row">
      <span className="setting-text">
        Answer prompts in the agent's chat
        <small>When on, an Allow in the agent's app counts as yours. When off, prompts are answered only in this panel.</small>
      </span>
      <span className="check-field">
        <input type="checkbox" checked={on === true} onChange={(event) => setOn(event.target.checked)} />
      </span>
    </label>
  );
}

function DefaultProject({ state }: { state: T3State }): ReactNode {
  const [value, setValue] = useStored<string>(DEFAULT_PROJECT_KEY, NO_PROJECT);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, open, () => setOpen(false));
  const options = [
    { id: NO_PROJECT, label: 'No project' },
    { id: LAST_PROJECT, label: 'Last used project' },
    ...pickableProjects(state.projects, state.scratchRoot).map((project) => ({ id: project.id, label: project.title })),
  ];
  const current = options.find((option) => option.id === value) ?? options[0];
  return (
    <div className="setting-row">
      <span className="setting-text">
        Project on a new tab
        <small>Where a thread starts when you open the panel on a tab</small>
      </span>
      <div className="picker" ref={box}>
        <button type="button" className="row-btn" aria-haspopup="listbox" aria-expanded={open} aria-label="Project on a new tab" onClick={() => setOpen(!open)}>
          <span className="setting-value">{current?.label}</span>
          <ChevronDown size={ICON.xs} aria-hidden="true" />
        </button>
        {open ? (
          <div className="popover setting-popover" role="listbox" aria-label="Project on a new tab">
            {options.map((option, index) => (
              <div key={option.id}>
                {index === 2 ? <div className="picker-divider" /> : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={option.id === current?.id}
                  className={option.id === current?.id ? 'model-row active' : 'model-row'}
                  onClick={() => {
                    setValue(option.id);
                    setOpen(false);
                  }}
                >
                  <span className="project-name">{option.label}</span>
                  {option.id === current?.id ? <Check size={ICON.sm} className="row-check" aria-hidden="true" /> : null}
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'sites', label: 'Sites' },
];

export function Settings({
  live,
  state,
  tab,
  connections,
  onTab,
  onClose,
}: {
  live: LiveState;
  state: T3State;
  tab: SettingsTab;
  connections?: boolean | undefined;
  onTab: (tab: SettingsTab) => void;
  onClose: () => void;
}): ReactNode {
  return (
    <ApprovalStack
      order={ownerCardIds(live)}
      keys={live.prompts.map((prompt) => promptCardId(prompt.id))}
    >
      <div className="screen">
        {/* T3's settings bar: "Settings / <page>" and Close, with no sidebar toggle. */}
        <Bar crumbs={['Settings', TABS.find((entry) => entry.id === tab)?.label ?? 'General']} actions={<CloseButton label="Close settings" id="btn-settings-back" onClick={onClose} />} />
        <nav className="settings-tabs" aria-label="Settings">
          {TABS.map((entry) => (
            <button type="button" key={entry.id} className={entry.id === tab ? 'active' : ''} aria-current={entry.id === tab ? 'page' : undefined} onClick={() => onTab(entry.id)}>
              {entry.label}
            </button>
          ))}
        </nav>
        <div className="settings-scroll" data-settings-page-scroll>
          {tab === 'general' ? (
            <>
              <div className="settings-page settings-top">
                {state.status === 'ready' ? <DefaultProject state={state} /> : null}
                <NotifyWhenWaiting />
                <AnswerInChat />
                <Connections live={live} state={state} startOpen={connections === true} />
              </div>
              <Appearance />
            </>
          ) : null}
          {tab === 'sites' ? <Sites live={live} state={state} /> : null}
        </div>
        {live.prompts.length > 0 || live.secrets.length > 0 || live.confirms.length > 0 ? (
          <div className="dock">
            <PromptCards
              prompts={live.prompts}
              secrets={live.secrets}
              confirms={live.confirms}
              threadTitle={threadTitleOf(state)}
              currentTabId={live.currentTab?.id}
              askerName={askerName(live, state)}
              onManageSites={tab === 'sites' ? undefined : () => onTab('sites')}
            />
          </div>
        ) : null}
      </div>
    </ApprovalStack>
  );
}
