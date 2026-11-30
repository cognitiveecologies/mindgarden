import { google, type Auth } from 'googleapis';
import { getSetting, setSetting } from '../db.ts';

/**
 * Google OAuth (authorization-code grant, offline access) for the nightly
 * Docs export. Token refresh isn't hand-rolled,
 * the official `googleapis` client refreshes on its own once it holds a
 * refresh_token, emitting a 'tokens' event this file persists.
 *
 * Tokens live server-side only, in `settings` via getSetting/setSetting —
 * routes/google.ts never returns them to the browser, only a
 * {connected, email} status, same pattern as every other integration's
 * status endpoint here.
 */

const SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/userinfo.email',
];

const SETTING_REFRESH_TOKEN = 'google_refresh_token';
const SETTING_ACCESS_TOKEN = 'google_access_token';
const SETTING_EXPIRES_AT = 'google_expires_at';
const SETTING_EMAIL = 'google_email';
const SETTING_OAUTH_STATE = 'google_oauth_state';

export function isConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function credentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set — see .env.example.');
  }
  return { clientId, clientSecret };
}

/** The server's own origin — Google redirects the browser here directly, not through Vite's dev proxy, so only the server (which holds the client secret) ever sees the authorization code. */
export function redirectUri(): string {
  const port = process.env.API_PORT ?? 7428;
  return `http://localhost:${port}/api/google/callback`;
}

function randomState(): string {
  return Array.from({ length: 16 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
}

function newClient(): Auth.OAuth2Client {
  const { clientId, clientSecret } = credentials();
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri());
}

export function buildAuthorizeUrl(): string {
  const client = newClient();
  const state = randomState();
  setSetting(SETTING_OAUTH_STATE, state);
  return client.generateAuthUrl({
    // 'offline' is what makes Google issue a refresh_token at all; 'consent'
    // forces the consent screen every time so a *second* connect attempt
    // (e.g. after a manual disconnect) still gets one — Google otherwise
    // only issues a refresh_token on an account's very first authorization.
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPES,
    state,
  });
}

export function verifyState(state: string | undefined): boolean {
  const expected = getSetting(SETTING_OAUTH_STATE);
  return Boolean(expected) && state === expected;
}

export async function exchangeCodeForToken(code: string): Promise<void> {
  const client = newClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error(
      'Google did not return a refresh token — if you\'ve connected this app before, revoke its access at '
      + 'myaccount.google.com/permissions and try connecting again.',
    );
  }
  setSetting(SETTING_REFRESH_TOKEN, tokens.refresh_token);
  if (tokens.access_token) setSetting(SETTING_ACCESS_TOKEN, tokens.access_token);
  if (tokens.expiry_date) setSetting(SETTING_EXPIRES_AT, String(tokens.expiry_date));

  client.setCredentials(tokens);
  const oauth2 = google.oauth2({ version: 'v2', auth: client });
  const { data } = await oauth2.userinfo.get();
  if (data.email) setSetting(SETTING_EMAIL, data.email);
}

/** An authenticated client, refreshing automatically — the 'tokens' listener is what makes a refreshed access token survive past this one request. */
export function getAuthClient(): Auth.OAuth2Client | null {
  const refreshToken = getSetting(SETTING_REFRESH_TOKEN);
  if (!refreshToken) return null;

  const client = newClient();
  client.setCredentials({
    refresh_token: refreshToken,
    access_token: getSetting(SETTING_ACCESS_TOKEN) || undefined,
    expiry_date: Number(getSetting(SETTING_EXPIRES_AT)) || undefined,
  });
  client.on('tokens', (tokens) => {
    if (tokens.access_token) setSetting(SETTING_ACCESS_TOKEN, tokens.access_token);
    if (tokens.expiry_date) setSetting(SETTING_EXPIRES_AT, String(tokens.expiry_date));
    if (tokens.refresh_token) setSetting(SETTING_REFRESH_TOKEN, tokens.refresh_token);
  });
  return client;
}

export function isConnected(): boolean {
  return Boolean(getSetting(SETTING_REFRESH_TOKEN));
}

export function storedEmail(): string | null {
  return getSetting(SETTING_EMAIL) || null;
}

export function disconnect(): void {
  setSetting(SETTING_REFRESH_TOKEN, '');
  setSetting(SETTING_ACCESS_TOKEN, '');
  setSetting(SETTING_EXPIRES_AT, '');
  setSetting(SETTING_EMAIL, '');
}
