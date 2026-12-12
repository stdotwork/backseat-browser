/** What an agent's row in setup and Connections says: whether a session from it has connected, and what to do if not. */
import type { SetupAgent } from './catalog';

export interface AgentStatus {
  text: string;
  /** Show the Ready badge: the entry is there and, when the helper records it, a session has connected. */
  ready: boolean;
  /** Offer Add: the agent is installed and has no entry. */
  add: boolean;
}

/**
 * The row for one agent. Agents read their MCP config when a session starts, so an entry added while one runs is
 * only used by the next session; until one connects the row says to restart. A helper too old to record connections
 * (`recordsConnections` absent) gets the text from before it did, and so does an entry that does not name its agent
 * (`tagged` is not true) and has no time: the helper cannot tell whether a session from it connected.
 */
export function agentStatus(agent: SetupAgent | undefined, name: string, recordsConnections: boolean, now: number = Date.now()): AgentStatus {
  if (agent === undefined) return { text: 'Waiting for the helper', ready: false, add: false };
  if (!agent.registered) {
    return agent.found
      ? { text: `Add to use this browser from sessions you start in ${name}`, ready: false, add: true }
      : { text: 'Not installed', ready: false, add: false };
  }
  if (!recordsConnections) return { text: `Sessions you start in ${name} can use this browser`, ready: true, add: false };
  const at = connectionTime(agent.lastConnectedAt);
  if (!Number.isNaN(at) && at <= now + CLOCK_SKEW_MS) return { text: `Connected ${sinceText(at, now)}`, ready: true, add: false };
  if (agent.tagged !== true) return { text: `Sessions you start in ${name} can use this browser`, ready: true, add: false };
  return { text: `Added. Restart ${name} to use this browser`, ready: false, add: false };
}

/** The time as `toISOString` writes it, or NaN for anything else (an older helper kept any string `Date.parse` read). */
function connectionTime(value: string | undefined): number {
  if (value === undefined) return Number.NaN;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value ? time : Number.NaN;
}

/** A time this far ahead of the panel's clock is still "just now"; one further ahead is not a time a session connected. */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** In a sentence, unlike the compact `timeAgo` of lists ("5m"): "just now", "5 min ago", "2 hours ago", "yesterday", "3 days ago", or the date for anything older than a week. */
export function sinceText(at: number, now: number = Date.now()): string {
  const seconds = (now - at) / 1000;
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const days = calendarDays(at, now);
  if (days === 0) {
    const hours = Math.floor(minutes / 60);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return `on ${new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

/** Midnights between the two times, in the local time zone. */
function calendarDays(at: number, now: number): number {
  const day = (time: number): number => {
    const date = new Date(time);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  };
  return day(now) - day(at);
}
