import type { SetupAgent, SetupStatus } from '@backseat-browser/protocol';

import type { Agents } from './agents/conversations.js';
import { findExecutable } from './agents/locate.js';
import { findT3Environment } from './agents/t3-environment.js';
import { homeDirectoryOf } from './helper-layout.js';
import { agentConfigPath, hasAgentServer, installAgent, type Agent } from './install.js';
import type { McpCommand } from './install-config.js';

const SETUP_AGENTS: readonly SetupAgent[] = ['claude', 'codex'];

export interface SetupOptions {
  env: NodeJS.ProcessEnv;
  /** The `backseat-browser mcp` command an agent is told to start. */
  server: McpCommand;
  /** T3's state comes from the agents' own probe, which is cached. */
  agents: Pick<Agents, 'status'>;
  /** Where the agent CLIs are looked for; tests pass their own. */
  find?: (name: string, env: NodeJS.ProcessEnv) => Promise<string | undefined>;
}

/**
 * What the side panel's first-run steps show and do: which agents can be wired to Backseat Browser, and the one-click wiring.
 * Reading the status reads each agent's config file and starts no agent command; only adding one does.
 */
export class Setup {
  private readonly find: NonNullable<SetupOptions['find']>;

  constructor(private readonly options: SetupOptions) {
    this.find = options.find ?? findExecutable;
  }

  async status(refresh = false): Promise<SetupStatus> {
    const { env } = this.options;
    const home = homeDirectoryOf(env);
    const [agents, t3] = await Promise.all([
      Promise.all(
        SETUP_AGENTS.map(async (id) => ({
          id,
          found: (await this.find(id, env)) !== undefined,
          // A config that cannot be read or parsed has no entry Backseat Browser could rely on.
          registered: await hasAgentServer(id, agentConfigPath(id, home, env)).catch(() => false),
        })),
      ),
      this.options.agents.status(refresh).then(async ({ t3: state }): Promise<SetupStatus['t3']> => {
        if (state.state !== 'running') return { state: state.state };
        const environment = await findT3Environment(env);
        return 'origin' in environment ? { state: state.state, origin: environment.origin } : { state: state.state };
      }),
    ]);
    return { agents, t3 };
  }

  /** Registers Backseat Browser in one agent's user config, exactly as `backseat-browser install --claude|--codex` does; the browser link is left alone. */
  async addAgent(value: unknown): Promise<SetupStatus> {
    if (value !== 'claude' && value !== 'codex') throw new Error('Choose Claude Code or Codex.');
    const agent: Agent = value;
    const executable = this.options.find === undefined ? await findExecutable(agent, this.options.env) : undefined;
    await installAgent({
      agent,
      home: homeDirectoryOf(this.options.env),
      env: this.options.env,
      server: this.options.server,
      executable,
    });
    return await this.status();
  }
}
