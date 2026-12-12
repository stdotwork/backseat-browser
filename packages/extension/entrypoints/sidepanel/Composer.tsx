import { plainName, type AgentImage } from '@backseat-browser/protocol';
import { Check, ChevronUp, FileText, Globe, Hand, Lock, MousePointerSquareDashed, Paperclip, PenLine, Plus, Search, ShieldCheck, ShieldOff, SquareDashedMousePointer, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { PickState } from '../../src/element-pick';
import { PICK_PORT } from '../../src/pick-port';

import { MicButton, type Dictation } from './Dictation';
import { errorText, panel } from './lib/api';
import { acceptFor, attachmentProblems, draftAttachment, fileBase64, transferFiles, type AttachmentTarget, type DraftAttachment } from './lib/attachments';
import { choiceLabel, isModelName, reasoningOption, RUNTIME_MODES, type Choice, type PickerProvider } from './lib/catalog';
import { linkLabel, newElementKey, type DraftElement } from './lib/element-context';
import { compactModelName } from './lib/model-short-name';
import { canShareTab, refreshPanel, type LiveState } from './lib/store';
import { t3, type ChatAttachment } from './lib/t3-client';
import { insertDictation } from './lib/voice';
import { GLYPH_STROKE, ICON, ProviderIcon, useDismiss, useInkAlign } from './ui';

/** One row: every control in the same 32 px circle or pill, their ink on one centre line, 12 px from the frame. */
const ROW_ALIGN = { edges: true, centres: true };
/** The logo and the words of the model chip share the row's centre line. */
const CHIP_ALIGN = { centres: true };
/** T3 Code's composer send glyph, drawn at the row's 16 px with the row's 1.5 px stroke. */
function SendArrow(): ReactNode {
  return (
    <svg width={ICON.md} height={ICON.md} viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5" stroke="currentColor" strokeWidth={1.3125} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** T3 Code's stop square, drawn at the row's 16 px like the send arrow and the other icons beside it. */
function StopSquare(): ReactNode {
  return (
    <svg width={ICON.md} height={ICON.md} viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
      <rect x="3" y="3" width="8" height="8" rx="1.75" />
    </svg>
  );
}

export function ModelPicker({
  providers,
  choice,
  onChoice,
  access,
}: {
  providers: PickerProvider[];
  choice: Choice | undefined;
  onChoice: (choice: Choice) => void;
  /** T3 threads: the access level, in the footer. */
  access?: AccessControl | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const chip = useInkAlign<HTMLButtonElement>(CHIP_ALIGN);
  const [rail, setRail] = useState(choice?.provider);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const close = (): void => {
    setOpen(false);
    setQuery('');
  };
  useDismiss(box, open, close);
  useEffect(() => {
    if (open) setRail(choice?.provider ?? providers[0]?.id);
  }, [open]);

  const label = choiceLabel(providers, choice);
  const provider = providers.find((entry) => entry.id === rail) ?? providers[0];
  const models = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (provider?.models ?? []).filter((model) => needle === '' || model.name.toLowerCase().includes(needle) || model.slug.toLowerCase().includes(needle));
  }, [provider, query]);
  const selected = provider?.models.find((model) => provider.id === choice?.provider && model.slug === choice.model);
  const reasoning = reasoningOption(selected);
  const reasoningValue = reasoning === undefined ? undefined : (choice?.options[reasoning.id] ?? reasoning.currentValue ?? reasoning.options?.find((option) => option.isDefault === true)?.id);
  const typed = query.trim();
  const canUseTyped = provider?.customModels === true && isModelName(typed) && !provider.models.some((model) => model.slug === typed);

  return (
    <div className="picker" ref={box}>
      <button
        type="button"
        className="model-chip"
        ref={chip}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={access === undefined ? undefined : `${label.name}${label.effort === undefined ? '' : ` · ${label.effort}`} · ${RUNTIME_MODES.find((mode) => mode.id === access.value)?.label ?? access.value}`}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        disabled={providers.length === 0}
      >
        <ProviderIcon driver={label.driver} size={ICON.md} />
        <span className="model-chip-name">{label.name}</span>
        {label.effort === undefined ? null : <span className="model-chip-effort">{label.effort}</span>}
      </button>
      {open ? (
        <div className="popover model-popover" role="dialog" aria-label="Choose a model">
          <div className="model-body">
            {providers.length < 2 ? null : (
              <div className="model-rail" role="tablist" aria-label="Providers">
                {providers.map((entry) => (
                  <button
                    type="button"
                    key={entry.id}
                    role="tab"
                    aria-selected={entry.id === provider?.id}
                    aria-label={entry.name}
                    title={entry.unavailable === undefined ? entry.name : `${entry.name}: ${entry.unavailable}`}
                    className={entry.id === provider?.id ? 'rail-btn active' : 'rail-btn'}
                    onClick={() => setRail(entry.id)}
                  >
                    <ProviderIcon driver={entry.driver} name={entry.name} size={ICON.md} />
                  </button>
                ))}
              </div>
            )}
            <div className="model-main">
              <label className="model-search">
                <Search size={ICON.md} aria-hidden="true" />
                <input
                  autoFocus
                  placeholder={provider?.customModels === true ? 'Search or type a model…' : 'Search models…'}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !canUseTyped || provider === undefined || models.length > 0) return;
                    event.preventDefault();
                    onChoice({ provider: provider.id, model: typed, options: {} });
                    setQuery('');
                    setOpen(false);
                  }}
                />
              </label>
              {provider?.unavailable === undefined ? null : <p className="model-note">{provider.unavailable}</p>}
              <div className="model-list">
                {models.map((model) => {
                  const active = provider?.id === choice?.provider && model.slug === choice?.model;
                  return (
                    <button
                      type="button"
                      key={model.slug || 'default'}
                      className={active ? 'model-row active' : 'model-row'}
                      title={model.name}
                      onClick={() => {
                        if (provider === undefined) return;
                        onChoice({ provider: provider.id, model: model.slug, options: active ? (choice?.options ?? {}) : {} });
                        setQuery('');
                        if (reasoningOption(model) === undefined) close();
                      }}
                    >
                      <ProviderIcon driver={provider?.driver} name={provider?.name} size={ICON.sm} />
                      <span>{compactModelName(model, provider?.driver)}</span>
                      {active ? <Check size={ICON.sm} className="row-check" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
                {canUseTyped ? (
                  <button
                    type="button"
                    className="model-row"
                    onClick={() => {
                      if (provider === undefined) return;
                      onChoice({ provider: provider.id, model: typed, options: {} });
                      setQuery('');
                      setOpen(false);
                    }}
                  >
                    <ProviderIcon driver={provider?.driver} name={provider?.name} size={ICON.sm} />
                    <span className="project-name">Use “{typed}”</span>
                  </button>
                ) : null}
                {models.length === 0 && !canUseTyped ? <p className="model-note">No models match.</p> : null}
              </div>
            </div>
          </div>
          {reasoning?.options === undefined || choice === undefined ? null : (
            <div className="model-reasoning">
              <span className="model-reasoning-label">{reasoning.label || 'Reasoning'}</span>
              <div className="segmented" role="radiogroup" aria-label={reasoning.label || 'Reasoning'}>
                {reasoning.options.map((option) => (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={option.id === reasoningValue}
                    key={option.id}
                    className={option.id === reasoningValue ? 'active' : ''}
                    onClick={() => onChoice({ ...choice, options: { ...choice.options, [reasoning.id]: option.id } })}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {access === undefined ? null : (
            <div className="model-footer">
              <AccessMenu {...access} />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const MODE_ICONS: Record<string, typeof ShieldCheck> = { 'approval-required': Lock, 'auto-accept-edits': PenLine, auto: ShieldCheck, 'full-access': ShieldOff };

export interface AccessControl {
  value: string;
  modes?: string[] | undefined;
  onChange: (mode: string) => void;
}

/** The access level, in the model picker's footer as T3 Code has it: a small menu that opens upward. */
function AccessMenu({ value, modes, onChange }: AccessControl): ReactNode {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(box, open, () => setOpen(false));
  const options = RUNTIME_MODES.filter((mode) => modes === undefined || modes.includes(mode.id));
  const current = RUNTIME_MODES.find((mode) => mode.id === value);
  const ModeIcon = MODE_ICONS[value] ?? ShieldCheck;
  return (
    <div className="access" ref={box}>
      <button type="button" className="access-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`Access: ${current?.label ?? value}`} onClick={() => setOpen(!open)}>
        <ModeIcon size={ICON.xs} aria-hidden="true" />
        {current?.label ?? value}
        <ChevronUp size={ICON.xs} aria-hidden="true" />
      </button>
      {open ? (
        <div className="popover access-popover" role="menu" aria-label="Access">
          {options.map((mode) => {
            const Icon = MODE_ICONS[mode.id] ?? ShieldCheck;
            return (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={mode.id === value}
                key={mode.id}
                className="menu-row"
                onClick={() => {
                  onChange(mode.id);
                  setOpen(false);
                }}
              >
                <Icon size={ICON.sm} className="menu-icon" aria-hidden="true" />
                <span>
                  <strong>{mode.label}</strong>
                  <small>{mode.hint}</small>
                </span>
                {mode.id === value ? <Check size={ICON.sm} className="row-check" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** The chip of a running T3 thread: its model is fixed, and the popover holds the access level. */
export function ThreadModelPicker({ name, effort, driver, access }: { name: string; effort?: string | undefined; driver?: string | undefined; access?: AccessControl | undefined }): ReactNode {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useInkAlign<HTMLButtonElement>(CHIP_ALIGN);
  const fixed = useInkAlign<HTMLSpanElement>(CHIP_ALIGN);
  useDismiss(box, open, () => setOpen(false));
  const mode = RUNTIME_MODES.find((entry) => entry.id === access?.value)?.label;
  const chip = (
    <>
      <ProviderIcon driver={driver} size={ICON.md} />
      <span className="model-chip-name">{name}</span>
      {effort === undefined ? null : <span className="model-chip-effort">{effort}</span>}
    </>
  );
  if (access === undefined)
    return (
      <span className="model-chip static" ref={fixed}>
        {chip}
      </span>
    );
  return (
    <div className="picker" ref={box}>
      <button type="button" className="model-chip" ref={button} aria-haspopup="dialog" aria-expanded={open} title={`${name}${effort === undefined ? '' : ` · ${effort}`}${mode === undefined ? '' : ` · ${mode}`}`} onClick={() => setOpen(!open)}>
        {chip}
      </button>
      {open ? (
        <div className="popover model-popover" role="dialog" aria-label="This thread's model and access">
          <div className="model-fixed">
            <ProviderIcon driver={driver} size={ICON.md} />
            <span className="model-chip-name">{name}</span>
            {effort === undefined ? null : <span className="model-chip-effort">{effort}</span>}
            <small>This thread keeps its model</small>
          </div>
          <div className="model-footer">
            <AccessMenu {...access} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A tab the thread holds, or what the next message would share (a whole group when the owner made one). */
export function TabChip({
  title,
  state,
  onToggle,
  removeLabel,
  tabs,
  group,
  nextMessage,
  ownerUsing,
}: {
  title: string;
  state: 'held' | 'pending' | 'off';
  onToggle: () => void;
  removeLabel?: string;
  /** Every tab that goes with it, when that is more than one. */
  tabs?: readonly { title: string }[] | undefined;
  group?: string | undefined;
  /** In a running conversation: say that it goes with the next message, unlike the tabs already shared. */
  nextMessage?: boolean;
  /** The owner marked this tab as theirs: agents may read it, not act on it, until it is handed back. */
  ownerUsing?: boolean;
}): ReactNode {
  const count = tabs?.length ?? 1;
  const noun = count > 1 ? `these ${count} tabs` : 'this tab';
  if (state === 'off') {
    return (
      <button type="button" className="tab-chip off" onClick={onToggle} title={`Share ${noun} when you send`}>
        <Plus size={ICON.xs} aria-hidden="true" />
        <span>{count > 1 ? `Share ${count} tabs` : 'Share this tab'}</span>
      </button>
    );
  }
  const name = count > 1 ? `${plainName(group ?? '', 50) || 'Tab group'} · ${count} tabs` : title || 'Current tab';
  const hint = state === 'held' ? `"${title}" is shared with this thread` : count > 1 ? `Shared when you send:\n${(tabs ?? []).map((tab) => tab.title || 'Untitled').join('\n')}` : `"${title}" is shared when you send`;
  return (
    <span className={state === 'pending' && nextMessage === true ? 'tab-chip pending' : 'tab-chip'} title={hint}>
      <Globe size={ICON.xs} aria-hidden="true" />
      <span className="tab-chip-title">{name}</span>
      {state === 'pending' && nextMessage === true ? <small>next message</small> : null}
      {ownerUsing === true ? <small>You're using this</small> : null}
      <button type="button" aria-label={removeLabel ?? (count > 1 ? "Don't share these tabs" : "Don't share this tab")} onClick={onToggle}>
        <X size={ICON.xs} aria-hidden="true" />
      </button>
    </span>
  );
}

/**
 * "I'm using this tab", on a tab an agent holds: the owner marks it as theirs while they work in it, and agents may still
 * read it but not act on it or move it, until the owner hands it back.
 */
export function OwnerUseChip({ using, onToggle }: { using: boolean; onToggle: () => void }): ReactNode {
  return (
    <button
      type="button"
      className={using ? 'tab-chip owner-use on' : 'tab-chip off owner-use'}
      aria-pressed={using}
      onClick={onToggle}
      title={using ? "Agents can read this tab but not act on it or move it. Hand it back when you're done." : 'Stop agents acting on this tab while you work in it'}
    >
      <Hand size={ICON.xs} aria-hidden="true" />
      <span>{using ? 'Hand back' : "I'm using this tab"}</span>
    </button>
  );
}

/** An attached file: a thumbnail for an image, a file icon otherwise, and its name; marked when it cannot be sent. */
function AttachmentChip({ attachment, problem, onRemove }: { attachment: DraftAttachment; problem?: string | undefined; onRemove: () => void }): ReactNode {
  return (
    <span className={problem === undefined ? 'file-chip' : 'file-chip problem'} title={problem ?? attachment.name}>
      {attachment.preview === undefined ? <FileText size={ICON.xs} aria-hidden="true" /> : <img src={attachment.preview} alt="" />}
      <span className="file-chip-name">{attachment.name}</span>
      <button type="button" aria-label={`Remove ${attachment.name}`} onClick={onRemove}>
        <X size={ICON.xs} aria-hidden="true" />
      </button>
    </span>
  );
}

/** A picked element above the text: its crop, or a pointer, and its name; its lines as `read` prints them on hover. */
function ElementChip({ draft, onRemove }: { draft: DraftElement; onRemove: () => void }): ReactNode {
  const { element } = draft;
  const image = element.image;
  const label = linkLabel(element.label);
  return (
    <span className="file-chip element-chip" title={[label, ...element.lines, element.url].join('\n')} data-element-chip>
      {image === undefined ? <MousePointerSquareDashed size={ICON.xs} aria-hidden="true" /> : <img src={`data:${image.mimeType};base64,${image.data}`} alt="" />}
      <span className="file-chip-name">{label}</span>
      <button type="button" aria-label={`Remove ${label}`} onClick={onRemove}>
        <X size={ICON.xs} aria-hidden="true" />
      </button>
    </span>
  );
}

/** "Pick element": the owner points at an element of this panel's tab, and the next message carries it. */
export interface ComposerPick {
  /** The tab shows a page an element can be picked on. */
  available: boolean;
  picking: boolean;
  items: readonly DraftElement[];
  onToggle: () => void;
  onRemove: (key: string) => void;
}

export interface ComposerAttachments {
  items: readonly DraftAttachment[];
  /** Why an attachment cannot go with this message, by key. */
  problems: ReadonlyMap<string, string>;
  /** What the file chooser offers. */
  accept?: string | undefined;
  onAdd: (files: File[]) => void;
  onRemove: (key: string) => void;
}

const draggingFiles = (event: DragEvent): boolean => event.dataTransfer !== null && [...event.dataTransfer.types].includes('Files');

/**
 * Files dragged anywhere over the panel go to this composer, as T3's whole-workspace drop does: while they are over it the
 * panel shows the drop overlay, and dropping attaches them. It listens on the window in the capture phase, ahead of
 * `guardPanelDrops`, which keeps a drop on a screen without a composer from doing anything.
 */
function usePanelDrop(attachments: ComposerAttachments | undefined): boolean {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(attachments);
  latest.current = attachments;
  const enabled = attachments !== undefined;
  useEffect(() => {
    if (!enabled) return;
    // dragenter and dragleave fire for every element crossed; the count reaches 0 only when the files leave the panel.
    let depth = 0;
    const onEnter = (event: DragEvent): void => {
      if (!draggingFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const onOver = (event: DragEvent): void => {
      if (!draggingFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    };
    const onLeave = (event: DragEvent): void => {
      if (!draggingFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (event: DragEvent): void => {
      if (!draggingFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      latest.current?.onAdd(transferFiles(event.dataTransfer));
    };
    const end = (): void => {
      depth = 0;
      setDragging(false);
    };
    window.addEventListener('dragenter', onEnter, true);
    window.addEventListener('dragover', onOver, true);
    window.addEventListener('dragleave', onLeave, true);
    window.addEventListener('drop', onDrop, true);
    window.addEventListener('dragend', end, true);
    return () => {
      window.removeEventListener('dragenter', onEnter, true);
      window.removeEventListener('dragover', onOver, true);
      window.removeEventListener('dragleave', onLeave, true);
      window.removeEventListener('drop', onDrop, true);
      window.removeEventListener('dragend', end, true);
      setDragging(false);
    };
  }, [enabled]);
  return dragging;
}

/**
 * Files dropped where no composer takes them do nothing: the panel never opens a dropped file in its place. A composer's
 * own listener runs first (capture phase) and marks the event handled.
 */
export function guardPanelDrops(): void {
  window.addEventListener('dragover', (event) => {
    if (event.defaultPrevented || !draggingFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'none';
  });
  window.addEventListener('drop', (event) => {
    if (draggingFiles(event)) event.preventDefault();
  });
}

/** T3's workspace drop overlay: a dashed frame over the whole panel with one centred line. */
function DropOverlay(): ReactNode {
  return (
    <div className="drop-overlay" data-panel-drop-overlay>
      <div className="drop-overlay-pill" role="status">
        <Paperclip size={ICON.md} aria-hidden="true" />
        Drop files to attach
      </div>
    </div>
  );
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running,
  canQueue,
  busy,
  placeholder,
  chip,
  picker,
  autoFocus,
  attachments,
  dictation,
  notice,
  waiting,
  pick,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop?: (() => void) | undefined;
  running: boolean;
  /** While it runs, a message waits for the turn to end. Without this it cannot be sent until then. */
  canQueue?: boolean;
  busy?: boolean;
  placeholder: string;
  chip?: ReactNode;
  picker: ReactNode;
  autoFocus?: boolean;
  attachments?: ComposerAttachments | undefined;
  dictation?: Dictation | undefined;
  /** A line above the box: why an attachment cannot go, or what the mic needs. */
  notice?: string | undefined;
  /** What Send waits for, and the line on screen that says so (the setup card's), which Send points to while it waits. */
  waiting?: { text: string; describedBy: string } | undefined;
  pick?: ComposerPick | undefined;
}): ReactNode {
  const input = useRef<HTMLTextAreaElement>(null);
  // The paperclip's and send's ink sit the composer's inset from its edges, and every control's ink stands on one line.
  const row = useInkAlign<HTMLDivElement>(ROW_ALIGN);
  const chooser = useRef<HTMLInputElement>(null);
  const dragging = usePanelDrop(attachments);
  useEffect(() => {
    const element = input.current;
    if (element === null) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [value]);
  const problems = attachments?.problems.size ?? 0;
  const hasContent = value.trim() !== '' || (attachments?.items.length ?? 0) > 0 || (pick?.items.length ?? 0) > 0;
  const canSend = hasContent && busy !== true && pick?.picking !== true && problems === 0 && dictation?.phase !== 'finishing';
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (attachments === undefined) return;
    const files = transferFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    attachments.onAdd(files);
  };
  const chips = chip !== undefined && chip !== null;
  const firstProblem = attachments?.items.map((item) => attachments.problems.get(item.key)).find((problem) => problem !== undefined);
  const shownNotice = firstProblem === undefined ? notice : `${firstProblem} Remove it to send.`;
  return (
    <>
      {dragging ? createPortal(<DropOverlay />, document.body) : null}
      {shownNotice === undefined ? null : (
        <p className={firstProblem === undefined ? 'composer-notice' : 'composer-notice problem'} role="status">
          {shownNotice}
        </p>
      )}
      <form
        className={dragging ? 'composer dragging' : 'composer'}
        data-chat-composer-form
        data-ink-frame
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSend();
        }}
      >
        {chips || (attachments?.items.length ?? 0) > 0 || (pick?.items.length ?? 0) > 0 ? (
          <div className="composer-chips">
            {chip}
            {pick?.items.map((item) => <ElementChip key={item.key} draft={item} onRemove={() => pick.onRemove(item.key)} />)}
            {attachments?.items.map((item) => <AttachmentChip key={item.key} attachment={item} problem={attachments.problems.get(item.key)} onRemove={() => attachments.onRemove(item.key)} />)}
          </div>
        ) : null}
        <textarea
          ref={input}
          className="composer-input"
          rows={1}
          value={value}
          placeholder={placeholder}
          aria-label="Message"
          autoFocus={autoFocus}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <div className="composer-row" ref={row}>
          {attachments === undefined ? null : (
            <>
              <button type="button" className="composer-icon" data-ink="box" aria-label="Attach files" title="Attach files" onClick={() => chooser.current?.click()}>
                <Paperclip size={ICON.md} strokeWidth={GLYPH_STROKE} aria-hidden="true" />
              </button>
              <input
                ref={chooser}
                type="file"
                multiple
                hidden
                {...(attachments.accept === undefined ? {} : { accept: attachments.accept })}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = '';
                  if (files.length > 0) attachments.onAdd(files);
                }}
              />
            </>
          )}
          {pick === undefined ? null : (
            <button
              type="button"
              className={pick.picking ? 'composer-icon active' : 'composer-icon'}
              data-ink="box"
              aria-label={pick.picking ? 'Stop picking' : 'Pick element'}
              aria-pressed={pick.picking}
              title={pick.picking ? 'Click an element in the page, or press Escape to stop' : pick.available ? 'Pick an element in this tab' : 'Elements can be picked on web pages only'}
              disabled={!pick.available && !pick.picking}
              onClick={pick.onToggle}
            >
              <SquareDashedMousePointer size={ICON.md} strokeWidth={GLYPH_STROKE} aria-hidden="true" />
            </button>
          )}
          <span className="composer-spacer" />
          {picker}
          {dictation === undefined ? null : <MicButton dictation={dictation} />}
          {running && onStop !== undefined ? (
            <button type="button" className="send-btn stop" data-ink="box" aria-label="Stop" title="Stop" onClick={onStop}>
              <StopSquare />
            </button>
          ) : null}
          {!running || onStop === undefined || (canQueue === true && hasContent) ? (
            <button
              type="submit"
              className="send-btn"
              data-ink="box"
              aria-label={running ? 'Queue message' : 'Send'}
              title={running ? 'Queue for when this turn ends' : waiting?.text}
              aria-describedby={waiting?.describedBy}
              disabled={!canSend}
            >
              <SendArrow />
            </button>
          ) : null}
        </div>
      </form>
    </>
  );
}

/** Puts dictated text into a draft at the textarea's selection and restores the caret after React updates it. */
export function dictateInto(value: string, text: string): string {
  const element = document.querySelector<HTMLTextAreaElement>('.composer-input');
  const active = element !== null && document.activeElement === element;
  const start = active ? element.selectionStart : value.length;
  const end = active ? element.selectionEnd : start;
  const next = insertDictation(value, text, start, end);
  if (active) {
    requestAnimationFrame(() => {
      if (document.activeElement === element) element.setSelectionRange(next.caret, next.caret);
    });
  }
  return next.value;
}

/** The composer's attached files for one draft, checked against what the agent it goes to can take. */
export function useComposerAttachments(target: AttachmentTarget): ComposerAttachments & { clear: () => void; forT3: (extra?: readonly File[]) => Promise<ChatAttachment[]>; forDirect: () => Promise<AgentImage[]> } {
  const [items, setItems] = useState<DraftAttachment[]>([]);
  const previews = useRef(new Set<string>());
  useEffect(() => {
    const held = previews.current;
    return () => {
      for (const url of held) URL.revokeObjectURL(url);
    };
  }, []);
  const drop = (removed: readonly DraftAttachment[]): void => {
    for (const item of removed) {
      if (item.preview === undefined) continue;
      URL.revokeObjectURL(item.preview);
      previews.current.delete(item.preview);
    }
  };
  const problems = useMemo(() => attachmentProblems(items, target), [items, target.kind, target.kind === 'direct' ? target.agent : '']);
  return {
    items,
    problems,
    accept: acceptFor(target),
    onAdd: (files) => {
      const added = files.map((file) => {
        const item = draftAttachment(file, crypto.randomUUID());
        if (item.mimeType.startsWith('image/') && item.size <= 20 * 1024 * 1024) {
          item.preview = URL.createObjectURL(file);
          previews.current.add(item.preview);
        }
        return item;
      });
      setItems((current) => [...current, ...added]);
    },
    onRemove: (key) =>
      setItems((current) => {
        drop(current.filter((item) => item.key === key));
        return current.filter((item) => item.key !== key);
      }),
    clear: () =>
      setItems((current) => {
        drop(current);
        return [];
      }),
    /** Uploads each file to T3, as its own composer does before sending; a failure takes back what was uploaded. */
    forT3: async (extra = []) => {
      const uploaded: ChatAttachment[] = [];
      try {
        for (const item of [...items, ...extra.map((file) => draftAttachment(file, crypto.randomUUID()))]) uploaded.push(await t3.uploadAttachment(item));
      } catch (error) {
        for (const done of uploaded) await t3.discardAttachment(done.id);
        throw error;
      }
      return uploaded;
    },
    forDirect: async () => await Promise.all(items.map(async (item) => ({ name: item.name, mimeType: item.mimeType, data: await fileBase64(item.file) }))),
  };
}

/**
 * The elements picked for one draft. The worker runs the browser's picker on the panel's tab and holds what it picked
 * until this takes it; a port held open while picking lets the worker turn the picker off if the panel goes away.
 */
export function useElementPicks(live: LiveState, onProblem: (text: string | undefined) => void): ComposerPick & { clear: () => void } {
  const [items, setItems] = useState<DraftElement[]>([]);
  const tab = live.currentTab;
  const picking = live.pick === 'picking' || live.pick === 'capturing';
  const available = canShareTab(tab);
  const problem = useRef(onProblem);
  problem.current = onProblem;
  useEffect(() => {
    if (tab === undefined || (live.pick !== 'picked' && live.pick !== 'failed')) return;
    let active = true;
    void panel<PickState>({ type: 'panel.pickTake', tabId: tab.id })
      .then((state) => {
        if (!active) return;
        if (state.state === 'picked') setItems((current) => [...current, { key: newElementKey(), element: state.element }]);
        if (state.state === 'failed') problem.current(state.error);
      })
      .catch(() => undefined)
      .finally(() => void refreshPanel());
    return () => {
      active = false;
    };
  }, [live.pick, tab?.id]);
  useEffect(() => {
    if (!picking || tab === undefined) return;
    const port = chrome.runtime?.connect?.({ name: `${PICK_PORT}${tab.id}` });
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      void panel({ type: 'panel.pickCancel', tabId: tab.id }).finally(() => void refreshPanel());
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      port?.disconnect();
    };
  }, [picking, tab?.id]);
  return {
    available,
    picking,
    items,
    onToggle: () => {
      if (tab === undefined) return;
      problem.current(undefined);
      void panel({ type: picking ? 'panel.pickCancel' : 'panel.pickStart', tabId: tab.id })
        .catch((failure: unknown) => problem.current(errorText(failure)))
        .finally(() => void refreshPanel());
    },
    onRemove: (key) => setItems((current) => current.filter((item) => item.key !== key)),
    clear: () => setItems([]),
  };
}
