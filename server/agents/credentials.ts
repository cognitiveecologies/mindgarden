import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/**
 * Which credential a Claude call spends. The reasoning is the whole basis of running Claude here without an API key:
 *
 * The Agent SDK spawns the same `claude` CLI that Claude Code runs as, and
 * that CLI prefers ANTHROPIC_API_KEY over the logged-in user's Keychain OAuth
 * login whenever it can see one. dotenv puts the key in process.env and the
 * subprocess inherits process.env, so without this every turn would bill per
 * token. Withholding the variable is the entire mechanism: the CLI falls
 * through to the Claude subscription.
 *
 * Consequence: the server has to run as the logged-in macOS user, because
 * that is whose Keychain holds `Claude Code-credentials`. It is also why the
 * parts of this app that use Claude only work while that login is live.
 */

export type Credential = 'subscription' | 'api';

/** Any one of these left in the subprocess environment silently redirects billing, so 'subscription' strips the whole family. */
const PROVIDER_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
] as const;

export function envFor(credential: Credential): Record<string, string | undefined> {
  const env = { ...process.env };
  if (credential === 'api') return env;
  for (const name of PROVIDER_VARS) delete env[name];
  return env;
}

export function apiKey(): string | null {
  return process.env.ANTHROPIC_API_KEY?.trim() || null;
}

/** The subscription window turned this request away — either shape means the same thing. */
export function isRateLimitRejection(message: SDKMessage): boolean {
  if (message.type === 'rate_limit_event') return message.rate_limit_info.status === 'rejected';
  if (message.type === 'assistant') return message.error === 'rate_limit';
  return false;
}

/**
 * Errors meaning "this machine's subscription credential is not usable"
 * rather than "the request had a problem". Deliberately excludes
 * 'overloaded' and 'server_error': those are not credential-shaped, so
 * retrying on an API key would likely fail identically.
 */
const CREDENTIAL_FAILURE_ERRORS = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'billing_error',
]);

export function isCredentialFailure(message: SDKMessage): boolean {
  return message.type === 'assistant'
    && message.error !== undefined
    && CREDENTIAL_FAILURE_ERRORS.has(message.error);
}

/**
 * A result's `subtype` alone does not mean the turn succeeded: `subtype:
 * 'success'` can still carry `is_error: true` (the "Not logged in — please
 * run /login" case puts the login prompt where reply text would be).
 */
export function isSuccess<T extends { subtype: string; is_error: boolean }>(result: T): result is T & { subtype: 'success' } {
  return result.subtype === 'success' && !result.is_error;
}
