import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { DATA_DIR, getDb, newId, now } from '../db.ts';
import { envFor, isCredentialFailure, isRateLimitRejection, isSuccess, type Credential } from './credentials.ts';

/**
 * The one place that calls query() for a *conversation* (oneshot.ts is the
 * stateless sibling).
 *
 * "Each agent is a persistent thread" lives here: look up the agent's last
 * session_id, pass it as `resume`, save whatever comes back. The thread lives
 * in the `agent_session` table, not in memory, so restarting the server is
 * invisible to the conversation.
 *
 * Always the subscription — this app never spends an API key on these
 * turns. If the Mac's Claude login is missing or rate-limited the turn ends
 * with `error_not_authenticated` / `error_rate_limited` and the UI says so;
 * everything that doesn't need Claude keeps working.
 */

export interface AgentSpec {
  /** Names the persistent session and the working directory, e.g. 'cartographer'. */
  agentId: string;
  model: string;
  /** Appended to the Claude Code preset, so tool-calling behaviour stays intact. */
  systemPrompt: string;
  mcpServers: NonNullable<Options['mcpServers']>;
  /** Fully-qualified (`mcp__server__tool`) — the only things the agent can do. */
  allowedTools: string[];
  maxTurns?: number;
  /** Run in a new session and don't remember it — for turns that carry everything they need in the prompt, so an ever-growing history would only cost usage. */
  fresh?: boolean;
}

export type RuntimeEvent =
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string }
  | { type: 'result'; resultSubtype: string; credential: Credential; detail?: string };

export function agentDir(agentId: string): string {
  const dir = resolve(DATA_DIR, 'agents', agentId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export async function* runAgent(spec: AgentSpec, prompt: string): AsyncGenerator<RuntimeEvent> {
  const previousSessionId = spec.fresh ? null : getSessionId(spec.agentId);
  const credential: Credential = 'subscription';
  let sessionId = previousSessionId ?? '';

  const options: Options = {
    cwd: agentDir(spec.agentId),
    model: spec.model,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: spec.systemPrompt },
    // Empty on purpose. Omitted, the SDK loads *every* settings source — the writer's
    // own ~/.claude (global instructions, skills, hooks) and this repo's
    // CLAUDE.md, the developer's guide to the codebase — and hands them to the
    // agent as conversation context. The agent's whole world is the system
    // prompt above and the tools below.
    settingSources: [],
    resume: previousSessionId ?? undefined,
    // No filesystem, bash or web tools: it can only do what the narrow tools below allow.
    tools: [],
    mcpServers: spec.mcpServers,
    allowedTools: spec.allowedTools,
    // Running as the writer's logged-in claude.ai account auto-attaches THEIR
    // connectors (Gmail, Drive, Calendar…) to every session. Every boundary
    // here rests on a tool's absence, so switch them off.
    settings: { disableClaudeAiConnectors: true },
    maxTurns: spec.maxTurns ?? 30,
    env: envFor(credential),
  };

  let finalResult: Extract<SDKMessage, { type: 'result' }> | null = null;
  let apiKeySource: string | undefined;
  let rejected = false;
  let credentialFailure = false;
  let caught: Error | null = null;
  /** The CLI reports a failed API call (unsupported model, invalid request…) as an assistant message carrying `error`, with the explanation as its text — and then a "success" result with no tokens. Keep the text so it can be shown. */
  let apiError: string | null = null;

  try {
    for await (const message of query({ prompt, options })) {
      const typed = message as SDKMessage;

      if (typed.type === 'system' && typed.subtype === 'init') {
        sessionId = typed.session_id;
        // 'none' = subscription OAuth; 'ANTHROPIC_API_KEY' = paying per token.
        // Persisted in agent_run so a regression shows up rather than hides.
        apiKeySource = typed.apiKeySource;
      }
      if (process.env.MIND_GARDEN_DEBUG) traceTools(spec.agentId, typed);

      if (typed.type === 'assistant') {
        if (isRateLimitRejection(typed)) rejected = true;
        if (isCredentialFailure(typed)) credentialFailure = true;
        // A message carrying a structured `error` is the CLI's own synthetic notice, not model output.
        if (typed.error && !isRateLimitRejection(typed) && !isCredentialFailure(typed)) {
          const notice = (typed.message.content as { type: string; text?: string }[]).filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
          apiError = notice || String(typed.error);
        }
        if (!typed.error) {
          for (const block of typed.message.content as { type: string; text?: string; name?: string }[]) {
            if (block.type === 'text' && block.text) yield { type: 'text', text: block.text };
            if (block.type === 'tool_use' && block.name) yield { type: 'tool', name: block.name };
          }
        }
      }
      if (typed.type === 'rate_limit_event' && isRateLimitRejection(typed)) rejected = true;
      if (typed.type === 'result') finalResult = typed;
    }
  } catch (error) {
    // A credential failure can arrive as the CLI process exiting, not as a message.
    caught = error as Error;
  }

  const unusable = rejected || credentialFailure;
  const subtype = apiError ? 'error_api'
    : finalResult
    ? isSuccess(finalResult)
      ? finalResult.subtype
      : credentialFailure ? 'error_not_authenticated' : rejected ? 'error_rate_limited' : finalResult.subtype
    : credentialFailure ? 'error_not_authenticated'
    : rejected ? 'error_rate_limited'
    : caught ? 'error_exception' : 'error_no_result';

  recordRun(spec.agentId, sessionId, credential, apiKeySource ?? null, subtype, finalResult?.total_cost_usd ?? null);
  if (sessionId && !spec.fresh) saveSessionId(spec.agentId, sessionId);

  if (!finalResult && !unusable && caught) throw caught;
  yield { type: 'result', resultSubtype: subtype, credential, ...(apiError ? { detail: apiError } : {}) };
}

function traceTools(agentId: string, message: SDKMessage): void {
  if (message.type === 'assistant') {
    console.log(`[msg:${agentId}] assistant error=${String(message.error)} content=${JSON.stringify(message.message.content).slice(0, 800)}`);
  } else if (message.type === 'result') {
    console.log(`[msg:${agentId}] result ${message.subtype} terminal=${String((message as { terminal_reason?: string }).terminal_reason)} ${JSON.stringify('result' in message ? message.result : '').slice(0, 500)}`);
  }
  const blocks = (message as { message?: { content?: unknown } }).message?.content;
  if (!Array.isArray(blocks)) return;
  for (const block of blocks as { type?: string; name?: string; input?: unknown; is_error?: boolean; content?: unknown }[]) {
    if (block.type === 'tool_use') console.log(`[tool:${agentId}] ${block.name} ${JSON.stringify(block.input).slice(0, 300)}`);
    else if (block.type === 'tool_result') console.log(`[tool:${agentId}] -> ${block.is_error ? 'ERROR ' : ''}${JSON.stringify(block.content).slice(0, 300)}`);
  }
}

function getSessionId(agentId: string): string | null {
  const row = getDb().prepare('SELECT session_id FROM agent_session WHERE agent_id = ?').get(agentId) as { session_id: string } | undefined;
  return row?.session_id ?? null;
}

function saveSessionId(agentId: string, sessionId: string): void {
  getDb()
    .prepare(
      `INSERT INTO agent_session (agent_id, session_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET session_id = excluded.session_id, updated_at = excluded.updated_at`,
    )
    .run(agentId, sessionId, now());
}

export function recordRun(agentId: string, sessionId: string, credential: Credential, apiKeySource: string | null, subtype: string, cost: number | null): void {
  getDb()
    .prepare(
      `INSERT INTO agent_run (id, agent_id, session_id, credential, api_key_source, result_subtype, cost_usd, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(newId(), agentId, sessionId || null, credential, apiKeySource, subtype, cost, now());
}

/** Forget an agent's thread so the next turn starts fresh. Its transcript and everything it wrote are untouched. */
export function resetAgentSession(agentId: string): void {
  getDb().prepare('DELETE FROM agent_session WHERE agent_id = ?').run(agentId);
}

/** What the last run showed — for the health pill. Null until anything has run. */
export function lastRunStatus(): { ok: boolean | null; lastRunAt: string | null; lastResult: string | null } {
  const row = getDb().prepare('SELECT result_subtype, created_at FROM agent_run ORDER BY created_at DESC LIMIT 1').get() as
    { result_subtype: string; created_at: string } | undefined;
  if (!row) return { ok: null, lastRunAt: null, lastResult: null };
  return { ok: row.result_subtype === 'success', lastRunAt: row.created_at, lastResult: row.result_subtype };
}

/** Turns the SDK's terse subtypes into a sentence the writer can act on. */
export function describeResult(subtype: string, detail?: string): string | null {
  switch (subtype) {
    case 'error_api': return `Claude couldn't run: ${detail ?? 'the request was refused'}`;
    case 'success': return null;
    case 'error_not_authenticated': return "Claude isn't signed in on this Mac — open Claude Code in a terminal and run /login, then try again.";
    case 'error_rate_limited': return "Claude's usage window is full right now. Try again in a little while — nothing was lost.";
    case 'error_max_turns': return 'Claude ran out of steps on that one. Whatever it had done is kept; try again to carry on.';
    default: return `Claude couldn't finish that (${subtype}). Anything it did get done is kept and can be undone.`;
  }
}
