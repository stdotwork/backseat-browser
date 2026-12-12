import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawn as realSpawn } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import type { ChildProcess } from 'node:child_process';

import type { AgentConversation } from '@backseat-browser/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { claimNote, claudeArgs, t3SendArgs, t3ShowArgs, t3StartArgs } from '../src/agents/commands.js';
import { Agents, parseStartParams } from '../src/agents/conversations.js';
import { readFileSync } from 'node:fs';
import { run, stopProcess, type Spawn } from '../src/agents/process.js';
import { findExecutable } from '../src/agents/locate.js';

// The real search, also behind `Agents`, until a test narrows it.
const locate = await vi.importActual<typeof import('../src/agents/locate.js')>('../src/agents/locate.js');
vi.mock('../src/agents/locate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agents/locate.js')>();
  return { ...actual, findExecutable: vi.fn(actual.findExecutable) };
});
import { t3ShowJson } from './t3-show-fixture.js';

const CLAIM = 'abcdefghijklmnop1234';
const realClaude = (await findExecutable('claude', { PATH: '', HOME: '/nonexistent' })) !== undefined;

interface Call {
  command: string;
  args: string[];
  stdin: string;
  cwd?: unknown;
}
interface Script {
  stdout?: string;
  stderr?: string;
  code?: number;
  /** Keeps the process running until this resolves. */
  hold?: Promise<void>;
}
type Handler = (call: Call) => Script | Promise<Script>;

let root: string;
let home: string;
let bin: string;
let agents: Agents | undefined;
let calls: Call[];
let handler: Handler;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backseat-browser-agents-'));
  home = join(root, 'home');
  bin = join(root, 'bin');
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  calls = [];
  handler = () => ({});
});

afterEach(async () => {
  vi.mocked(findExecutable).mockImplementation(locate.findExecutable);
  await agents?.close();
  agents = undefined;
  await rm(root, { recursive: true, force: true });
});

async function install(...names: string[]): Promise<void> {
  for (const name of names) {
    await writeFile(join(bin, name), '#!/bin/sh\n');
    await chmod(join(bin, name), 0o755);
  }
}

function fakeSpawn(command: string, args: string[], options: { cwd?: unknown }): ChildProcess {
  const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let stdin = '';
  const finish = async (): Promise<void> => {
    const call: Call = { command, args, stdin, cwd: options.cwd };
    calls.push(call);
    const script = await handler(call);
    await script.hold;
    if (script.stdout !== undefined) stdout.write(script.stdout);
    if (script.stderr !== undefined) stderr.write(script.stderr);
    stdout.end();
    stderr.end();
    await new Promise((resolve) => setTimeout(resolve, 20));
    child.emit('close', script.code ?? 0);
  };
  child.stdin = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      stdin += chunk.toString();
      callback();
    },
    final(callback) {
      callback();
      void finish();
    },
  });
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = () => true;
  setImmediate(() => child.emit('spawn'));
  return child as unknown as ChildProcess;
}

function make(extraEnv: NodeJS.ProcessEnv = {}): Agents {
  agents = new Agents({
    env: { PATH: bin, HOME: home, ...extraEnv },
    server: { command: 'node', args: ['/x/cli.js', 'mcp'] },
    spawn: fakeSpawn,
    pollMs: 10,
  });
  return agents;
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 4_000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function view(id: string): AgentConversation {
  const found = agents?.list().find((conversation) => conversation.id === id);
  if (found === undefined) throw new Error('no conversation');
  return found;
}

const showJson = (status: string, latestRunId: string, messages: unknown[] = []): string =>
  t3ShowJson({ status, latestRunId, title: 'Thread title' }, messages);

describe('parseStartParams', () => {
  const base = { via: 'claude', message: 'hi', claim: CLAIM };

  it('accepts a valid request and trims optional fields', () => {
    expect(parseStartParams({ ...base, via: 't3', project: ' /p ', provider: 'inst', model: 'm' })).toEqual({
      via: 't3', message: 'hi', claim: CLAIM, images: [], project: '/p', provider: 'inst', model: 'm',
    });
    expect(parseStartParams({ ...base, project: '  ', model: null })).toEqual({ ...base, images: [] });
  });

  it('rejects a project or model starting with a dash', () => {
    expect(() => parseStartParams({ ...base, project: '-rf' })).toThrow('Invalid project');
    expect(() => parseStartParams({ ...base, model: '-x' })).toThrow('Invalid model');
    expect(() => parseStartParams({ ...base, via: 't3', provider: '-x', model: 'm' })).toThrow('Invalid provider');
  });

  it('rejects a model containing a space', () => {
    expect(() => parseStartParams({ ...base, model: 'a b' })).toThrow('Invalid model');
  });

  it('rejects a provider for a direct run', () => {
    expect(() => parseStartParams({ ...base, provider: 'x', model: 'm' })).toThrow('A provider instance applies only to T3 threads');
  });

  it('rejects an invalid claim, message, agent or body', () => {
    expect(() => parseStartParams({ ...base, claim: 'short' })).toThrow('Invalid claim code');
    expect(() => parseStartParams({ ...base, claim: undefined })).toThrow('Invalid claim code');
    expect(() => parseStartParams({ ...base, message: '   ' })).toThrow('The message is empty');
    expect(() => parseStartParams({ ...base, message: 'x'.repeat(100_001) })).toThrow('longer than');
    expect(() => parseStartParams({ ...base, via: 'gemini' })).toThrow('Invalid agent');
    expect(() => parseStartParams('nope')).toThrow('Invalid start request');
    expect(() => parseStartParams({ ...base, model: 5 })).toThrow('Invalid field');
  });
});

describe('Agents.status', () => {
  it('reports T3 running when the probe says no project matches', async () => {
    await install('t3', 'claude');
    // Only the test's folder counts: after PATH the search also looks in system folders, where the host may have a real `codex`.
    vi.mocked(findExecutable).mockImplementation(async (name, env, platform) => {
      const found = await locate.findExecutable(name, env, platform);
      return found?.startsWith(root) === true ? found : undefined;
    });
    handler = () => ({ code: 1, stderr: "No T3 Code project matches '/'\n" });
    const status = await make().status();
    expect(status.t3).toMatchObject({ state: 'running', path: join(bin, 't3') });
    expect(status.claude).toBe(join(bin, 'claude'));
    expect(status.codex).toBeUndefined();
    expect(calls[0]?.args).toEqual(['thread', 'list', '--json', '--project', process.platform === 'win32' ? 'C:\\' : '/']);
  });

  it('reports T3 stopped with the first stderr line', async () => {
    await install('t3');
    handler = () => ({ code: 1, stderr: 'No running T3 Code server uses /x\nmore' });
    expect((await make().status()).t3).toEqual({
      state: 'stopped', path: join(bin, 't3'), detail: 'No running T3 Code server uses /x',
    });
  });

  it('reports T3 error for other failures', async () => {
    await install('t3');
    handler = () => ({ code: 2 });
    expect((await make().status()).t3).toMatchObject({ state: 'error', detail: 't3 exited with code 2' });
  });

  it('reports T3 missing when there is no t3', async () => {
    // BACKSEAT_BROWSER_T3 is used alone when set, so a real t3 in the usual install folders cannot be found instead.
    const status = await make({ BACKSEAT_BROWSER_T3: join(bin, 't3') }).status();
    expect(status.t3).toEqual({ state: 'missing', detail: 'T3 Code was not found.' });
  });
});

describe('T3 conversations', () => {
  async function startT3(): Promise<AgentConversation> {
    return await make().start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj', provider: 'inst', model: 'm1' });
  }

  it('refuses a provider without a model, and a missing project', async () => {
    await install('t3');
    await expect(make().start({ via: 't3', message: 'x', claim: CLAIM, project: '/p', provider: 'inst' })).rejects.toThrow('both a provider');
    await expect(make().start({ via: 't3', message: 'x', claim: CLAIM })).rejects.toThrow('Choose a T3 project');
    expect(calls).toEqual([]);
  });

  it('starts a thread with the claim note on stdin and follows it until idle', async () => {
    await install('t3');
    let shows = 0;
    handler = (call) => {
      if (call.args[1] === 'start') return { stdout: '{"threadId":"th1","runId":"r1"}' };
      shows += 1;
      return {
        stdout:
          shows < 3
            ? showJson('running', 'r1', [{ role: 'user', text: `Do it${claimNote(CLAIM)}` }])
            : showJson('idle', 'r1', [
                { role: 'user', text: `Do it${claimNote(CLAIM)}` },
                { role: 'assistant', text: 'Done.' },
              ]),
      };
    };
    const started = await startT3();
    expect(calls[0]?.args).toEqual(t3StartArgs({ project: '/proj', provider: 'inst', model: 'm1' }));
    expect(calls[0]?.stdin).toBe(`Do it${claimNote(CLAIM)}`);
    expect(started).toMatchObject({ via: 't3', threadId: 'th1', status: 'running', project: '/proj', provider: 'inst', model: 'm1' });
    expect(started.messages).toEqual([{ role: 'user', text: 'Do it' }]);

    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(shows).toBe(3);
    expect(calls.at(-1)?.args).toEqual(t3ShowArgs('th1'));
    expect(view(started.id).messages).toEqual([
      { role: 'user', text: 'Do it' },
      { role: 'assistant', text: 'Done.' },
    ]);
    expect(view(started.id).title).toBe('Thread title');
    const shown = JSON.stringify(view(started.id).messages);
    expect(shown).not.toContain('[Backseat Browser]');
  });

  it('keeps polling while the thread still shows an older run than the one just sent', async () => {
    await install('t3');
    let shows = 0;
    handler = (call) => {
      if (call.args[1] === 'start') return { stdout: '{"threadId":"th1","runId":"r2"}' };
      shows += 1;
      return { stdout: shows <= 4 ? showJson('idle', 'r1') : showJson('idle', 'r2', [{ role: 'assistant', text: 'ok' }]) };
    };
    const started = await startT3();
    await waitFor(() => shows >= 3, 'several polls');
    expect(view(started.id).status).toBe('running');
    await waitFor(() => shows >= 5 && view(started.id).status === 'idle', 'idle');
    expect(view(started.id).messages).toEqual([{ role: 'assistant', text: 'ok' }]);
  });

  it('sends a follow-up with thread send and polls again', async () => {
    await install('t3');
    let phase = 'first';
    handler = (call) => {
      if (call.args[1] === 'start') return { stdout: '{"threadId":"th1","runId":"r1"}' };
      if (call.args[1] === 'send') {
        phase = 'second';
        return { stdout: '{"threadId":"th1","runId":"r2"}' };
      }
      return {
        stdout:
          phase === 'first'
            ? showJson('idle', 'r1', [{ role: 'assistant', text: 'one' }])
            : showJson('idle', 'r2', [{ role: 'assistant', text: 'one' }, { role: 'assistant', text: 'two' }]),
      };
    };
    const started = await startT3();
    await waitFor(() => view(started.id).status === 'idle', 'first idle');
    const sent = await make2(agents).send(started.id, 'more');
    expect(sent.status).toBe('running');
    const sendCall = calls.find((call) => call.args[1] === 'send');
    expect(sendCall?.args).toEqual(t3SendArgs('th1'));
    expect(sendCall?.stdin).toBe('more');
    await waitFor(() => view(started.id).messages.length === 2 && view(started.id).status === 'idle', 'second idle');
    expect(view(started.id).messages.at(-1)).toEqual({ role: 'assistant', text: 'two' });
  });

  it('throws the first stderr line when t3 fails to start', async () => {
    await install('t3');
    handler = () => ({ code: 1, stderr: 'No running T3 Code server uses /proj\nx' });
    await expect(startT3()).rejects.toThrow('No running T3 Code server uses /proj');
    expect(agents?.list()).toEqual([]);
  });
});

function make2(value: Agents | undefined): Agents {
  if (value === undefined) throw new Error('no agents');
  return value;
}

describe('direct runs', () => {
  const claudeStream = (sessionId: string, text: string): string =>
    [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId }),
      JSON.stringify({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'text', text }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: sessionId, result: text }),
    ].join('\n') + '\n';

  it('runs claude with the message on stdin, records the reply, and resumes the session on the next send', async () => {
    await install('claude');
    let turn = 0;
    handler = () => {
      turn += 1;
      return { stdout: claudeStream('sess-1', turn === 1 ? 'Hello' : 'Again') };
    };
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM, model: 'opus', project: home });
    expect(calls[0]?.command).toBe(join(bin, 'claude'));
    expect(calls[0]?.cwd).toBe(home);
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(calls[0]?.stdin).toBe('Hi');
    const sent = calls[0]?.args ?? [];
    const claimFile = (JSON.parse(sent[sent.indexOf('--mcp-config') + 1] as string) as { mcpServers: Record<string, { args: string[] }> }).mcpServers['backseat-browser']?.args.at(-1);
    expect(sent).toEqual(claudeArgs({ server: { command: 'node', args: ['/x/cli.js', 'mcp'] }, claimFile, env: { PATH: bin, HOME: home }, model: 'opus' }));
    expect(view(started.id)).toMatchObject({ threadId: 'sess-1', project: home });
    expect(view(started.id).messages).toEqual([
      { role: 'user', text: 'Hi' },
      { role: 'assistant', text: 'Hello' },
    ]);

    await agents?.send(started.id, 'More');
    await waitFor(() => view(started.id).status === 'idle' && view(started.id).messages.length === 4, 'second turn');
    const resume = calls[1]?.args ?? [];
    expect(resume[resume.indexOf('--resume') + 1]).toBe('sess-1');
    expect(calls[1]?.stdin).toBe('More');
    expect(view(started.id).messages.at(-1)).toEqual({ role: 'assistant', text: 'Again' });
  });

  it('refuses a send while the run is still working', async () => {
    await install('claude');
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    handler = () => ({ stdout: claudeStream('sess-1', 'late'), hold });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    expect(started.status).toBe('running');
    await expect(make2(agents).send(started.id, 'again')).rejects.toThrow('still working');
    release();
    await waitFor(() => view(started.id).status === 'idle', 'idle');
  });

  it('ends failed with an error message when the process exits with an error', async () => {
    await install('claude');
    handler = () => ({ code: 1, stderr: 'boom happened\nsecond line' });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'failed', 'failed');
    expect(view(started.id).error).toBe('boom happened');
    expect(view(started.id).messages.at(-1)).toEqual({ role: 'error', text: 'boom happened' });
  });

  it('runs codex and parses its events', async () => {
    await install('codex');
    handler = () => ({
      stdout: [
        '{"type":"thread.started","thread_id":"cx-1"}',
        '{"type":"item.completed","item":{"type":"agent_message","text":"Hi there"}}',
        '{"type":"turn.completed"}',
      ].join('\n') + '\n',
    });
    const started = await make().start({ via: 'codex', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(view(started.id).threadId).toBe('cx-1');
    expect(view(started.id).messages.at(-1)).toEqual({ role: 'assistant', text: 'Hi there' });
    expect(basename(calls[0]?.command ?? '')).toBe('codex');
  });

  // The usual install folders are searched after PATH, so a real claude in /usr/bin would be found.
  it.skipIf(realClaude)('refuses to start when the CLI is missing', async () => {
    await expect(make().start({ via: 'claude', message: 'Hi', claim: CLAIM })).rejects.toThrow('Claude Code was not found');
  });

  it('refuses to start in a folder that does not exist', async () => {
    await install('claude');
    make();
    await expect(make2(agents).start({ via: 'claude', message: 'Hi', claim: CLAIM, project: join(root, 'nope') })).rejects.toThrow('No such folder');
    await expect(make2(agents).start({ via: 'claude', message: 'Hi', claim: CLAIM, project: 'relative' })).rejects.toThrow('absolute path');
    expect(agents?.list()).toEqual([]);
  });

  it('refuses a send to an unknown conversation', async () => {
    await expect(make().send('nope', 'x')).rejects.toThrow('No such conversation');
    await expect(make2(agents).send(5, 'x')).rejects.toThrow('Invalid conversation id');
  });
});

describe('T3 polling', () => {
  const launch = '{"threadId":"th1","runId":"r1"}';

  it('keeps following a waiting run through running to idle', async () => {
    await install('t3');
    const states = ['waiting', 'waiting', 'running', 'idle'];
    let shows = 0;
    handler = (call) => {
      if (call.args[1] === 'start') return { stdout: launch };
      const status = states[Math.min(shows, states.length - 1)] as string;
      shows += 1;
      return { stdout: showJson(status, 'r1', status === 'idle' ? [{ role: 'assistant', text: 'Finished' }] : []) };
    };
    const started = await make().start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj' });
    await waitFor(() => view(started.id).status === 'waiting', 'waiting');
    await waitFor(() => view(started.id).status === 'idle', 'idle after waiting');
    expect(shows).toBe(4);
    expect(view(started.id).messages.at(-1)).toEqual({ role: 'assistant', text: 'Finished' });
  });

  it('shows a run that ended without completing as failed, with what happened to it', async () => {
    await install('t3');
    handler = (call) =>
      call.args[1] === 'start'
        ? { stdout: launch }
        : { stdout: t3ShowJson({ status: 'interrupted', latestRunId: 'r1' }, [{ role: 'user', runId: 'r1', text: 'Do it' }]) };
    const started = await make().start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj' });
    await waitFor(() => view(started.id).status === 'failed', 'failed');
    expect(view(started.id).error).toBe('The run was interrupted.');
    expect(view(started.id).messages.at(-1)).toEqual({ role: 'error', text: 'The run was interrupted.' });
  });

  it('ends failed, with a message, when polling reaches its time limit', async () => {
    await install('t3');
    handler = (call) => (call.args[1] === 'start' ? { stdout: launch } : { stdout: showJson('running', 'r1') });
    agents = new Agents({ env: { PATH: bin, HOME: home }, server: { command: 'node', args: [] }, spawn: fakeSpawn, pollMs: 5, pollGiveUpMs: 40 });
    const started = await agents.start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj' });
    await waitFor(() => view(started.id).status === 'failed', 'failed at the time limit');
    expect(view(started.id).error).toContain('stopped following');
    expect(view(started.id).messages.at(-1)?.role).toBe('error');
  });

  it('hides the claim code when the agent repeats it in a reply or the title', async () => {
    await install('t3');
    handler = (call) =>
      call.args[1] === 'start'
        ? { stdout: launch }
        : {
            stdout: t3ShowJson({ status: 'failed', latestRunId: 'r1', title: `Claim ${CLAIM}` }, [
              { role: 'assistant', runId: 'r1', text: `I used ${CLAIM} to claim the tab` },
            ]),
          };
    const started = await make().start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj' });
    await waitFor(() => view(started.id).status === 'failed', 'failed');
    expect(JSON.stringify(view(started.id))).not.toContain(CLAIM);
    expect(view(started.id).messages[0]?.text).toContain('I used');
  });
});

describe('status probe', () => {
  it('shares one t3 probe between overlapping refreshes', async () => {
    await install('t3');
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    handler = () => ({ code: 1, stderr: "No T3 Code project matches '/'", hold });
    make();
    const first = make2(agents).status(true);
    const second = make2(agents).status(true);
    await waitFor(() => calls.length >= 1, 'the probe');
    await new Promise((resolve) => setTimeout(resolve, 30));
    release();
    const [one, two] = await Promise.all([first, second]);
    expect(calls).toHaveLength(1);
    expect(one.t3.state).toBe('running');
    expect(two.t3.state).toBe('running');
  });
});

describe('direct turn claims', () => {
  const FRESH = 'zyxwvutsrqponmlk9876';
  const claudeReply = (text: string): string =>
    [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-1' }),
      JSON.stringify({ type: 'assistant', session_id: 'sess-1', message: { content: [{ type: 'text', text }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 'sess-1', result: text }),
    ].join('\n') + '\n';

  function claimFileOf(args: string[]): string | undefined {
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1] as string) as { mcpServers: Record<string, { args: string[] }> };
    const serverArgs = config.mcpServers['backseat-browser']?.args ?? [];
    const index = serverArgs.indexOf('--claim-file');
    return index === -1 ? undefined : serverArgs[index + 1];
  }

  it('hands each turn its own code in a private file, never on the command line, and removes the file', async () => {
    await install('claude');
    const seen: Array<{ path: string; code: string; mode: number }> = [];
    handler = async (call) => {
      expect(call.args.join(' ')).not.toContain(CLAIM);
      expect(call.args.join(' ')).not.toContain(FRESH);
      const path = claimFileOf(call.args) as string;
      seen.push({ path, code: await readFile(path, 'utf8'), mode: (await stat(path)).mode & 0o777 });
      return { stdout: claudeReply('ok') };
    };
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'first turn');
    await make2(agents).send(started.id, 'More', FRESH);
    await waitFor(() => view(started.id).status === 'idle' && view(started.id).messages.length === 4, 'second turn');
    expect(seen.map((entry) => entry.code)).toEqual([CLAIM, FRESH]);
    if (process.platform !== 'win32') expect(seen.map((entry) => entry.mode)).toEqual([0o600, 0o600]);
    expect(seen[0]?.path).not.toBe(seen[1]?.path);
    await waitFor(() => seen.every((entry) => !existsSync(entry.path)), 'the claim files to go');
  });

  it('starts a turn with no claim file when the owner has no tabs left to share', async () => {
    await install('claude');
    const files: Array<string | undefined> = [];
    handler = (call) => {
      files.push(claimFileOf(call.args));
      return { stdout: claudeReply('ok') };
    };
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'first turn');
    await make2(agents).send(started.id, 'More');
    await waitFor(() => view(started.id).messages.length === 4, 'second turn');
    expect(files[0]).toBeDefined();
    expect(files[1]).toBeUndefined();
  });

  it('refuses an invalid code on a send', async () => {
    await install('claude');
    handler = () => ({ stdout: claudeReply('ok') });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'first turn');
    await expect(make2(agents).send(started.id, 'More', 'short')).rejects.toThrow('Invalid claim code');
  });

  it('hides the code if a direct run prints it', async () => {
    await install('claude');
    handler = () => ({ stdout: claudeReply(`Your code is ${CLAIM}`) });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(JSON.stringify(view(started.id))).not.toContain(CLAIM);
  });

  it('shows a warning in the conversation when its claim fails', async () => {
    await install('claude');
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    handler = () => ({ stdout: claudeReply('ok'), hold });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    make2(agents).claimFailed(CLAIM, 'Unknown claim code');
    expect(view(started.id).messages.at(-1)?.role).toBe('error');
    expect(view(started.id).messages.at(-1)?.text).toContain('could not share');
    release();
    await waitFor(() => view(started.id).status === 'idle', 'idle');
  });
});

describe('a claim file the MCP server could not read', () => {
  const claudeDone = '{"type":"system","session_id":"s"}\n{"type":"result","subtype":"success","session_id":"s","result":"ok"}\n';
  const fileOf = (args: string[]): string => {
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1] as string) as { mcpServers: Record<string, { args: string[] }> };
    return config.mcpServers['backseat-browser']?.args.at(-1) as string;
  };

  it.each([
    ['missing', 'was missing'],
    ['not-private', 'other users could read it'],
    ['wrong-owner', 'belongs to another user'],
    ['not-a-file', 'not a regular file'],
    ['invalid', 'held no valid code'],
    ['unreadable', 'could not be opened'],
  ] as const)('warns in the conversation it belongs to: %s', async (problem, words) => {
    await install('claude');
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    handler = () => ({ stdout: claudeDone, hold });
    const other = await make().start({ via: 'claude', message: 'Other', claim: 'qrstuvwxyz0123456789' });
    const started = await make2(agents).start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => calls.length === 2, 'both runs');
    const file = fileOf(calls[1]?.args ?? []);
    make2(agents).claimFileFailed(file, problem);
    make2(agents).claimFileFailed(file, problem);
    const warnings = view(started.id).messages.filter((message) => message.role === 'error');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.text).toContain(words);
    expect(warnings[0]?.text).toContain('no tabs');
    expect(view(other.id).messages.filter((message) => message.role === 'error')).toEqual([]);
    release();
    await waitFor(() => view(started.id).status === 'idle', 'idle');
  });

  it('ignores a path no conversation wrote', async () => {
    await install('claude');
    handler = () => ({ stdout: claudeDone });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    make2(agents).claimFileFailed('/not/a/claim/file', 'missing');
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(view(started.id).messages.filter((message) => message.role === 'error')).toEqual([]);
  });
});

describe('shutting down', () => {
  it('does not start a status probe that was on its way when shutdown began', async () => {
    await install('t3');
    handler = () => ({ code: 1, stderr: "No T3 Code project matches '/'" });
    make();
    const probing = make2(agents).status(true);
    await make2(agents).close();
    await probing;
    expect(calls).toEqual([]);
  });

  it('does not start a direct turn that was being set up when shutdown began', async () => {
    await install('claude');
    make();
    const starting = make2(agents).start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await make2(agents).close();
    await expect(starting).rejects.toThrow('shutting down');
    expect(calls).toEqual([]);
    expect(agents?.list()).toEqual([]);
  });

  it('refuses new work once closed', async () => {
    await install('t3', 'claude');
    make();
    await make2(agents).close();
    await expect(make2(agents).start({ via: 't3', message: 'x', claim: CLAIM, project: '/p' })).rejects.toThrow('shutting down');
    await expect(make2(agents).start({ via: 'claude', message: 'x', claim: CLAIM })).rejects.toThrow('shutting down');
    expect(calls).toEqual([]);
  });

  it('does not arm a poll timer when t3 thread start finishes during shutdown', async () => {
    await install('t3');
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    handler = () => ({ stdout: '{"threadId":"th1","runId":"r1"}', code: 0, hold });
    const pollMs = 12_345;
    agents = new Agents({
      env: { PATH: bin, HOME: home },
      server: { command: 'node', args: ['/x/cli.js', 'mcp'] },
      spawn: fakeSpawn,
      pollMs,
    });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const starting = agents
        .start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj' })
        .then(() => undefined, (error: unknown) => error);
      await waitFor(() => calls.length === 1, 't3 thread start');
      const closing = agents.close();
      release();
      await closing;
      expect(await starting).toBeInstanceOf(Error);
      expect(((await starting) as Error).message).toContain('shutting down');
      expect(agents.list()).toEqual([]);
      expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === pollMs)).toBe(false);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('does not arm a poll timer when t3 thread send finishes during shutdown', async () => {
    await install('t3');
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    handler = (call) => {
      if (call.args[1] === 'start') return { stdout: '{"threadId":"th1","runId":"r1"}' };
      if (call.args[1] === 'send') return { stdout: '{"threadId":"th1","runId":"r2"}', code: 0, hold };
      return { stdout: showJson('idle', 'r1', [{ role: 'assistant', text: 'done' }]) };
    };
    const pollMs = 23;
    agents = new Agents({
      env: { PATH: bin, HOME: home },
      server: { command: 'node', args: ['/x/cli.js', 'mcp'] },
      spawn: fakeSpawn,
      pollMs,
    });
    const started = await agents.start({ via: 't3', message: 'Do it', claim: CLAIM, project: '/proj' });
    await waitFor(() => view(started.id).status === 'idle', 'first idle');
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    try {
      const sending = agents.send(started.id, 'more').then(() => undefined, (error: unknown) => error);
      await waitFor(() => calls.some((call) => call.args[1] === 'send'), 't3 thread send');
      const closing = agents.close();
      release();
      await closing;
      expect(await sending).toBeInstanceOf(Error);
      expect(((await sending) as Error).message).toContain('shutting down');
      expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === pollMs)).toBe(false);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });
});

describe('stopping processes', () => {
  // Ignores SIGTERM, and so does a child it starts in the same process group.
  const STUBBORN = `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    process.on('SIGTERM', () => undefined);
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' });
    writeFileSync(process.env.PIDS_FILE, JSON.stringify([process.pid, child.pid]));
    setInterval(() => undefined, 1000);
  `;

  async function stubborn(name: string): Promise<{ command: string; pidsFile: string }> {
    const script = join(root, 'stubborn.mjs');
    const pidsFile = join(root, 'pids.json');
    await writeFile(script, STUBBORN);
    const command = join(bin, name);
    await writeFile(command, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`);
    await chmod(command, 0o755);
    return { command, pidsFile };
  }

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  async function pidsFrom(file: string): Promise<number[]> {
    await waitFor(() => existsSync(file), 'the child to report its pids');
    await new Promise((resolve) => setTimeout(resolve, 30));
    return JSON.parse(await readFile(file, 'utf8')) as number[];
  }

  const spawnReal: Spawn = (command, args, options) => realSpawn(command, args, options);

  // These four start shell-script CLIs and signal process groups, which Windows has neither of.
  it.skipIf(process.platform === 'win32')('kills a direct run and its children that ignore SIGTERM, and marks it timed out', async () => {
    const { pidsFile } = await stubborn('claude');
    agents = new Agents({
      env: { PATH: bin, HOME: home, PIDS_FILE: pidsFile },
      server: { command: 'node', args: [] },
      spawn: spawnReal,
      directTimeoutMs: 400,
      graceMs: 150,
    });
    const started = await agents.start({ via: 'claude', message: 'Hi', claim: CLAIM });
    const pids = await pidsFrom(pidsFile);
    await waitFor(() => view(started.id).status === 'failed', 'the run to be stopped');
    expect(view(started.id).error).toContain('timed out');
    await waitFor(() => pids.every((pid) => !alive(pid)), 'both processes to die');
  });

  it.skipIf(process.platform === 'win32')('kills a running direct run on shutdown and waits for it', async () => {
    const { pidsFile } = await stubborn('claude');
    agents = new Agents({ env: { PATH: bin, HOME: home, PIDS_FILE: pidsFile }, server: { command: 'node', args: [] }, spawn: spawnReal, graceMs: 150 });
    const started = await agents.start({ via: 'claude', message: 'Hi', claim: CLAIM });
    const pids = await pidsFrom(pidsFile);
    await agents.close();
    // `close` waited for the run itself; its child, killed with the group, is reaped by init a moment later.
    expect(alive(pids[0] as number)).toBe(false);
    expect(view(started.id).status).toBe('failed');
    await waitFor(() => pids.every((pid) => !alive(pid)), 'the child to die with its group');
  });

  it('kills a group member that ignores SIGTERM after its leader exits on SIGTERM', async () => {
    const script = join(root, 'leader.mjs');
    const pidsFile = join(root, 'pids.json');
    await writeFile(script, `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' });
      setTimeout(() => writeFileSync(process.env.PIDS_FILE, JSON.stringify([process.pid, child.pid])), 150);
      process.on('SIGTERM', () => process.exit(0));
      setInterval(() => undefined, 1000);
    `);
    const child = realSpawn(process.execPath, [script], { env: { PIDS_FILE: pidsFile }, stdio: 'ignore', detached: true });
    const pids = await pidsFrom(pidsFile);
    try {
      await stopProcess(child, 200);
      await waitFor(() => !alive(pids[1] as number), 'the group member to die');
    } finally {
      for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });

  it('returns promptly once the whole group has gone', async () => {
    const child = realSpawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true });
    await new Promise((resolve) => child.once('spawn', resolve));
    const started = Date.now();
    await stopProcess(child, 5_000);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.skipIf(process.platform === 'win32')('kills a short command that ignores SIGTERM when it times out', async () => {
    const { command, pidsFile } = await stubborn('t3');
    const pending = run(spawnReal, command, [], { env: { PATH: bin, HOME: home, PIDS_FILE: pidsFile }, timeoutMs: 300, graceMs: 100 });
    const pids = await pidsFrom(pidsFile);
    await expect(pending).rejects.toThrow('did not finish');
    await waitFor(() => pids.every((pid) => !alive(pid)), 'both processes to die');
  });
});

describe('the thread view of a direct run', () => {
  const fixture = readFileSync(join(import.meta.dirname, 'fixtures', 'claude-stream-partial.ndjson'), 'utf8');
  const get = (id: string): AgentConversation => {
    if (agents === undefined) throw new Error('no agents');
    return agents.get(id);
  };

  it('fills items from a real Claude Code stream: the message, both tool calls and the streamed reply', async () => {
    await install('claude');
    handler = () => ({ stdout: fixture });
    const before = Date.now();
    const started = await make().start({ via: 'claude', message: 'Check it', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    const conversation = get(started.id);
    expect(conversation.items.map(({ kind }) => kind)).toEqual(['user', 'tool', 'tool', 'assistant']);
    expect(conversation.items[0]).toMatchObject({ kind: 'user', text: 'Check it' });
    expect(conversation.items[1]).toMatchObject({ kind: 'tool', name: 'status', output: 'Browsers: 0', status: 'done' });
    expect(conversation.items[2]).toMatchObject({ kind: 'tool', name: 'fail', output: 'boom', status: 'failed' });
    const reply = conversation.items[3];
    expect(reply).toMatchObject({ kind: 'assistant', text: 'Done: status reported 0 browsers connected, and fail returned the error "boom" as expected.' });
    expect(reply).not.toHaveProperty('streaming');
    expect(new Set(conversation.items.map(({ id }) => id)).size).toBe(4);
    expect(conversation.startedAt).toBeGreaterThanOrEqual(before);
    expect(conversation.finishedAt).toBeGreaterThanOrEqual(conversation.startedAt ?? Infinity);
    // The message list keeps working as before.
    expect(conversation.messages).toEqual([
      { role: 'user', text: 'Check it' },
      { role: 'assistant', text: 'Done: status reported 0 browsers connected, and fail returned the error "boom" as expected.' },
    ]);
  });

  it('keeps the list light: only `get` carries the items', async () => {
    await install('claude');
    handler = () => ({ stdout: fixture });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(view(started.id).items).toEqual([]);
    expect(get(started.id).items.length).toBeGreaterThan(0);
    expect(() => get('nope')).toThrow('No such conversation');
  });

  it('settles a block the process never ended and a tool that never reported', async () => {
    await install('claude');
    const line = (event: unknown): string => JSON.stringify({ type: 'stream_event', event });
    handler = () => ({
      code: 1,
      stdout:
        [
          line({ type: 'message_start', message: { id: 'm' } }),
          line({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
          line({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half' } }),
          line({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu', name: 'mcp__backseat-browser__act', input: {} } }),
        ].join('\n') + '\n',
    });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'failed', 'failed');
    const items = get(started.id).items;
    expect(items.find(({ kind }) => kind === 'assistant')).toMatchObject({ text: 'half' });
    expect(items.find(({ kind }) => kind === 'assistant')).not.toHaveProperty('streaming');
    expect(items.find(({ kind }) => kind === 'tool')).toMatchObject({ name: 'act', status: 'failed' });
    expect(items.at(-1)).toMatchObject({ kind: 'error' });
  });

  it('keeps the claim code out of every item, even one split across two deltas', async () => {
    await install('claude');
    const line = (event: unknown): string => JSON.stringify({ type: 'stream_event', event });
    const half = Math.floor(CLAIM.length / 2);
    handler = () => ({
      stdout:
        [
          line({ type: 'message_start', message: { id: 'm' } }),
          line({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
          line({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `code ${CLAIM.slice(0, half)}` } }),
          line({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${CLAIM.slice(half)} end` } }),
          JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: `out ${CLAIM}` }] } }),
          JSON.stringify({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'x', name: 'mcp__backseat-browser__tabs', input: { claim: CLAIM } }] } }),
          line({ type: 'content_block_stop', index: 0 }),
        ].join('\n') + '\n',
    });
    const started = await make().start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    const text = JSON.stringify(get(started.id).items);
    expect(text).not.toContain(CLAIM);
    expect(text).toContain('[claim code hidden]');
  });

  it('fills items from codex: a tool call that started and completed, and the reply', async () => {
    await install('codex');
    handler = () => ({
      stdout:
        [
          '{"type":"thread.started","thread_id":"cx-1"}',
          '{"type":"item.started","item":{"id":"item_0","type":"mcp_tool_call","server":"backseat-browser","tool":"read","arguments":{"tab":1},"status":"in_progress"}}',
          '{"type":"item.completed","item":{"id":"item_0","type":"mcp_tool_call","server":"backseat-browser","tool":"read","arguments":{"tab":1},"result":{"content":[{"type":"text","text":"a page"}]},"status":"completed"}}',
          '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Read it."}}',
          '{"type":"turn.completed"}',
        ].join('\n') + '\n',
    });
    const started = await make().start({ via: 'codex', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(get(started.id).items.map(({ kind }) => kind)).toEqual(['user', 'tool', 'assistant']);
    expect(get(started.id).items[1]).toMatchObject({ name: 'read', summary: '{"tab":1}', output: 'a page', status: 'done' });
    expect(get(started.id).items[2]).toMatchObject({ text: 'Read it.' });
  });

  it('numbers items apart between turns, though codex numbers its own again', async () => {
    await install('codex');
    handler = () => ({
      stdout:
        ['{"type":"thread.started","thread_id":"cx-1"}', '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"x"}}', '{"type":"turn.completed"}'].join('\n') + '\n',
    });
    const started = await make().start({ via: 'codex', message: 'Hi', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    await agents?.send(started.id, 'again');
    await waitFor(() => get(started.id).items.filter(({ kind }) => kind === 'assistant').length === 2, 'the second reply');
    const ids = get(started.id).items.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is empty for a T3 thread: its thread is in T3 Code', async () => {
    await install('t3');
    handler = ({ args }) => ({ stdout: args[1] === 'start' ? '{"threadId":"th1","runId":"r1"}' : showJson('idle', 'r1', [{ role: 'assistant', text: 'ok' }]) });
    const started = await make().start({ via: 't3', message: 'Hi', claim: CLAIM, project: '/p' });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    expect(get(started.id).items).toEqual([]);
  });
});

describe('stopping a direct run from the panel', () => {
  const spawnReal: Spawn = (command, args, options) => realSpawn(command, args, options);

  async function sleeper(): Promise<void> {
    const started = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu', name: 'mcp__backseat-browser__read', input: {} } } });
    const command = join(bin, 'claude');
    await writeFile(command, `#!/bin/sh\nprintf '%s\\n' '${started}'\n"${process.execPath}" -e "setTimeout(() => undefined, 30000)"\n`);
    await chmod(command, 0o755);
  }

  it.skipIf(process.platform === 'win32')('stops the process, goes back to idle, and says it was stopped rather than failed', async () => {
    await sleeper();
    agents = new Agents({ env: { PATH: bin, HOME: home }, server: { command: 'node', args: [] }, spawn: spawnReal, graceMs: 500 });
    const started = await agents.start({ via: 'claude', message: 'Hi', claim: CLAIM });
    await waitFor(() => agents?.get(started.id).items.some(({ kind }) => kind === 'tool') === true, 'the tool call to appear');
    const stopped = await agents.stop(started.id);
    expect([stopped.status, stopped.error]).toEqual(['idle', undefined]);
    expect(stopped.error).toBeUndefined();
    expect(stopped.finishedAt).toBeDefined();
    expect(stopped.items.at(-1)).toMatchObject({ kind: 'error', text: 'Stopped.' });
    expect(stopped.items.find(({ kind }) => kind === 'tool')).toMatchObject({ status: 'failed' });
    expect(stopped.messages.at(-1)).toEqual({ role: 'error', text: 'Stopped.' });
    // The conversation can be continued if the CLI had printed a session id; a stopped run is not broken.
    await expect(agents.stop(started.id)).resolves.toMatchObject({ status: 'idle' });
  });

  it('refuses to stop a T3 thread, which is stopped in T3 Code', async () => {
    await install('t3');
    handler = () => ({ stdout: '{"threadId":"th1","runId":"r1"}' });
    const started = await make().start({ via: 't3', message: 'Hi', claim: CLAIM, project: '/p' });
    await expect(agents?.stop(started.id)).rejects.toThrow('stopped in T3 Code');
    await expect(agents?.stop('nope')).rejects.toThrow('No such conversation');
  });
});

describe('direct runs with images', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const images = [{ name: 'shot.png', mimeType: 'image/png', data: PNG.toString('base64') }];

  it('sends Claude Code the message and images as one stream-json line and names them in the conversation', async () => {
    await install('claude');
    handler = () => ({
      stdout: `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' })}\n${JSON.stringify({ type: 'result', subtype: 'success', session_id: 's1', result: 'A logo' })}\n`,
    });
    const started = await make().start({ via: 'claude', message: 'What is this?', claim: CLAIM, images });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    const args = calls[0]?.args ?? [];
    expect(args[args.indexOf('--input-format') + 1]).toBe('stream-json');
    const line = JSON.parse(calls[0]?.stdin ?? '') as { message: { content: Array<{ type: string; text?: string; source?: { data: string } }> } };
    expect(line.message.content[0]).toEqual({ type: 'text', text: 'What is this?' });
    expect(line.message.content[1]?.source?.data).toBe(PNG.toString('base64'));
    expect(view(started.id).messages[0]).toEqual({ role: 'user', text: 'What is this?\n\n[image: shot.png]' });

    await agents?.send(started.id, 'And now?');
    await waitFor(() => calls.length === 2 && view(started.id).status === 'idle', 'second turn');
    expect(calls[1]?.args).not.toContain('--input-format');
    expect(calls[1]?.stdin).toBe('And now?');
  });

  it('gives Codex private image files for the turn and removes them when it ends', async () => {
    await install('codex');
    let seen: { path: string; mode: number; bytes: Buffer } | undefined;
    handler = async (call) => {
      const path = call.args.find((value) => value.startsWith('--image='))?.slice('--image='.length) ?? '';
      seen = { path, mode: (await stat(path)).mode & 0o777, bytes: await readFile(path) };
      return { stdout: `${JSON.stringify({ type: 'thread.started', thread_id: 't1' })}\n${JSON.stringify({ type: 'turn.completed' })}\n` };
    };
    const started = await make().start({ via: 'codex', message: 'Look', claim: CLAIM, images });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    if (process.platform !== 'win32') expect(seen?.mode).toBe(0o600);
    expect(seen?.bytes.equals(PNG)).toBe(true);
    expect(calls[0]?.stdin).toBe('Look');
    await waitFor(() => !existsSync(seen?.path ?? ''), 'the image files removed');
  });

  it('refuses images for a T3 thread, which takes them through T3 Code', async () => {
    await install('t3');
    await expect(make().start({ via: 't3', message: 'Hi', claim: CLAIM, project: home, images })).rejects.toThrow('through T3 Code');
    expect(calls).toEqual([]);
  });

  it('rolls back the pushed user message and item if runDirect fails to start in send()', async () => {
    await install('claude');
    handler = () => ({
      stdout: `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' })}\n${JSON.stringify({ type: 'result', subtype: 'success', session_id: 's1', result: 'Done' })}\n`,
    });
    const started = await make().start({ via: 'claude', message: 'First', claim: CLAIM });
    await waitFor(() => view(started.id).status === 'idle', 'idle');
    const messagesBefore = view(started.id).messages.length;
    const itemsBefore = view(started.id).items.length;

    // Close the manager so runDirect fails to start the second turn.
    await agents?.close();
    await expect(agents?.send(started.id, 'Second that fails')).rejects.toThrow(/shutting down/);
    expect(view(started.id).messages).toHaveLength(messagesBefore);
    expect(view(started.id).items).toHaveLength(itemsBefore);
  });
});
