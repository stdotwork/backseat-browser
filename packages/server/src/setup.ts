import { SETUP_AGENTS, isSetupAgent, type SetupStatus } from '@backseat-browser/protocol';

import type { AgentConnections } from './agent-connections.js';
import type { Agents } from './agents/conversations.js';
import { findExecutable } from './agents/locate.js';
import { findT3Environment } from './agents/t3-environment.js';
import { homeDirectoryOf } from './helper-layout.js';
import { agentConfigPath, agentEntry, installAgent, isAgentFound, type Agent } from './install.js';
import type { McpCommand } from './install-config.js';

export interface AgentRowsOptions {
  env: NodeJS.ProcessEnv;
  /** Where the agent CLIs are looked for; tests pass their own. */
  find?: (name: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  /** Override platform for detection in tests. */
  platform?: NodeJS.Platform;
  /** When each agent last connected; without it the rows say nothing about connections. */
  connections?: Pick<AgentConnections, 'lastConnected'>;
}

/**
 * One row per setup agent: found on this machine, has the entry, whether the entry names its agent, and when a session
 * from it last connected. It reads config files and looks up executables; it starts no agent command and needs no daemon.
 */
export async function agentRows(options: AgentRowsOptions): Promise<SetupStatus['agents']> {
  const { env, platform, connections } = options;
  const home = homeDirectoryOf(env);
  const detectOptions = { find: options.find ?? findExecutable, ...(platform === undefined ? {} : { platform }) };
  const connected = (await connections?.lastConnected().catch(() => undefined)) ?? {};
  return await Promise.all(
    SETUP_AGENTS.map(async (id) => {
      const lastConnectedAt = connected[id];
      // A config that cannot be read or parsed has no entry Backseat Browser could rely on.
      const entry = await agentEntry(id, agentConfigPath(id, home, env, platform)).catch(() => undefined);
      return {
        id,
        found: await isAgentFound(id, home, env, detectOptions),
        registered: entry !== undefined,
        ...(entry === undefined ? {} : { tagged: entry.tagged }),
        ...(lastConnectedAt === undefined ? {} : { lastConnectedAt }),
      };
    }),
  );
}

export interface SetupOptions {
  env: NodeJS.ProcessEnv;
  /** The `backseat-browser mcp` command an agent is told to start. */
  server: McpCommand;
  /** T3's state comes from the agents' own probe, which is cached. */
  agents: Pick<Agents, 'status'>;
  /** When each agent last connected; without it the status says nothing about connections. */
  connections?: Pick<AgentConnections, 'lastConnected'>;
  /** Where the agent CLIs are looked for; tests pass their own. */
  find?: (name: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  /** Override platform for detection in tests. */
  platform?: NodeJS.Platform;
  /** The helper's version, reported to the panel as `helperVersion`; undefined in a development build, which reports none. */
  version?: string | undefined;
}

/**
 * What the side panel's setup and Connections show and do: which agents are installed and can be wired to Backseat Browser,
 * and the one-click wiring. Reading the status reads each agent's config file and starts no agent command; only adding one does.
 */
export class Setup {
  private readonly find: NonNullable<SetupOptions['find']>;

  constructor(private readonly options: SetupOptions) {
    this.find = options.find ?? findExecutable;
  }

  async status(refresh = false): Promise<SetupStatus> {
    const { env, platform, connections } = this.options;
    const [agents, t3] = await Promise.all([
      agentRows({ env, find: this.find, ...(connections === undefined ? {} : { connections }), ...(platform === undefined ? {} : { platform }) }),
      this.options.agents.status(refresh).then(async ({ t3: state }): Promise<SetupStatus['t3']> => {
        if (state.state !== 'running') return { state: state.state };
        const environment = await findT3Environment(env);
        return 'origin' in environment ? { state: state.state, origin: environment.origin } : { state: state.state };
      }),
    ]);
    const { version } = this.options;
    return {
      agents,
      t3,
      server: this.options.server,
      ...(connections === undefined ? {} : { recordsConnections: true }),
      ...(version === undefined ? {} : { helperVersion: version }),
    };
  }

  /** Registers Backseat Browser in one agent's user config, as `backseat-browser install --<agent>` does; the browser link is left alone. */
  async addAgent(value: unknown): Promise<SetupStatus> {
    if (!isSetupAgent(value)) {
      throw new Error(`Unsupported agent. Choose one of: ${SETUP_AGENTS.join(', ')}.`);
    }
    const agent: Agent = value;
    const executable =
      this.options.find === undefined && (agent === 'claude' || agent === 'codex')
        ? await findExecutable(agent, this.options.env)
        : undefined;
    await installAgent({
      agent,
      home: homeDirectoryOf(this.options.env),
      env: this.options.env,
      server: this.options.server,
      executable,
      ...(this.options.platform === undefined ? {} : { platform: this.options.platform }),
    });
    return await this.status();
  }
}
