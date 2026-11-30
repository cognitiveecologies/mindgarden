import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { z } from 'zod';
import { envFor, isCredentialFailure, isRateLimitRejection, isSuccess } from './credentials.ts';
import { agentDir, describeResult, recordRun } from './runtime.ts';

/**
 * A stateless Claude call — no session, no persona, no tools — for work
 * that is "read this, answer that": search, outlines, extraction,
 * cross-referencing. The conversational sibling is runtime.ts `runAgent`.
 *
 * Always the subscription (never an API key), with the writer's own Claude config
 * and connectors switched off, exactly as runtime.ts does. A failure comes
 * back as a `ClaudeError` whose message is a sentence they can act on — not
 * swallowed (an unsupported model or a signed-out Mac otherwise arrives as a
 * silently empty reply).
 */

export class ClaudeError extends Error {}

export type ModelAlias = 'opus' | 'sonnet' | 'haiku';

export interface AskOptions {
  /** Aliases, not ids — the SDK's bundled CLI resolves them to a model it actually supports. */
  model: ModelAlias;
  /** Appended to the Claude Code preset. */
  system?: string;
}

/** The two calls the analyses make — injected, so their logic can be tested without Claude. */
export interface AiClient {
  text(prompt: string, opts: AskOptions): Promise<string>;
  json<T>(prompt: string, schema: z.ZodType<T>, opts: AskOptions): Promise<T>;
}

export async function askClaude(prompt: string, opts: AskOptions): Promise<string> {
  const options: Options = {
    cwd: agentDir('oneshot'),
    model: opts.model,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: opts.system ?? '' },
    tools: [],
    maxTurns: 1,
    settingSources: [],
    settings: { disableClaudeAiConnectors: true },
    env: envFor('subscription'),
  };

  let result: Extract<SDKMessage, { type: 'result' }> | null = null;
  let apiKeySource: string | undefined;
  let sessionId = '';
  let apiError: string | null = null;
  let rejected = false;
  let credentialFailure = false;
  let caught: Error | null = null;

  try {
    for await (const message of query({ prompt, options })) {
      const m = message as SDKMessage;
      if (m.type === 'system' && m.subtype === 'init') { apiKeySource = m.apiKeySource; sessionId = m.session_id; }
      if (m.type === 'assistant') {
        if (isRateLimitRejection(m)) rejected = true;
        if (isCredentialFailure(m)) credentialFailure = true;
        if (m.error && !isRateLimitRejection(m) && !isCredentialFailure(m)) {
          apiError = (m.message.content as { type: string; text?: string }[]).filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim() || String(m.error);
        }
      }
      if (m.type === 'rate_limit_event' && isRateLimitRejection(m)) rejected = true;
      if (m.type === 'result') result = m;
    }
  } catch (error) {
    caught = error as Error;
  }

  const subtype = apiError ? 'error_api'
    : credentialFailure ? 'error_not_authenticated'
    : rejected ? 'error_rate_limited'
    : result ? (isSuccess(result) ? 'success' : result.subtype)
    : caught ? 'error_exception' : 'error_no_result';
  recordRun('oneshot', sessionId, 'subscription', apiKeySource ?? null, subtype, result?.total_cost_usd ?? null);

  if (subtype !== 'success' || !result || !isSuccess(result)) {
    throw new ClaudeError(describeResult(subtype, apiError ?? undefined) ?? caught?.message ?? 'Claude did not answer.');
  }
  const text = result.result.trim();
  if (!text) throw new ClaudeError('Claude sent back an empty reply.');
  return text;
}

/**
 * Pulls the first JSON value out of a reply, tolerating a code fence or a
 * sentence of preamble around it (which models add despite being told not to).
 */
export function extractJson(reply: string): unknown {
  const unfenced = reply.replace(/```(?:json)?/gi, '');
  const start = unfenced.search(/[{[]/);
  if (start === -1) throw new Error('no JSON found in the reply');
  const open = unfenced[start]!;
  const close = open === '{' ? '}' : ']';
  for (let end = unfenced.lastIndexOf(close); end > start; end = unfenced.lastIndexOf(close, end - 1)) {
    try { return JSON.parse(unfenced.slice(start, end + 1)); } catch { /* try a shorter slice */ }
  }
  throw new Error('the JSON in the reply was malformed');
}

export async function askClaudeJson<T>(prompt: string, schema: z.ZodType<T>, opts: AskOptions): Promise<T> {
  let lastProblem = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await askClaude(attempt === 0 ? prompt : `${prompt}\n\n[Your previous reply could not be used: ${lastProblem}. Reply again with ONLY the JSON, no other text.]`, opts);
    try {
      const parsed = schema.safeParse(extractJson(reply));
      if (parsed.success) return parsed.data;
      lastProblem = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'root'}: ${i.message}`).join('; ');
    } catch (e) {
      lastProblem = (e as Error).message;
    }
  }
  throw new ClaudeError(`Claude's reply wasn't in the expected form (${lastProblem}). Try again.`);
}

export const claudeClient: AiClient = { text: askClaude, json: askClaudeJson };
