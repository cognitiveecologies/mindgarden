import { Router } from 'express';

export const dictationRouter = Router();

export function deepgramKey(): string | null {
  return process.env.DEEPGRAM_API_KEY?.trim() || null;
}

/** Only has to outlast one round trip plus the microphone permission prompt — it is checked when the socket opens, not while it streams. */
const TOKEN_TTL_SECONDS = 60;

/**
 * A short-lived Deepgram credential for the browser.
 * Audio goes browser → Deepgram directly, so no WebSocket proxy is needed; the
 * browser gets a token that expires in a minute and can only transcribe, and
 * the account key never leaves the server.
 */
dictationRouter.post('/token', async (_req, res) => {
  const key = deepgramKey();
  if (!key) { res.status(503).json({ error: 'Dictation is off — DEEPGRAM_API_KEY is not set.' }); return; }
  try {
    const response = await fetch('https://api.deepgram.com/v1/auth/grant', {
      method: 'POST',
      headers: { authorization: `Token ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: TOKEN_TTL_SECONDS }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) { res.status(502).json({ error: `Deepgram refused the key (${response.status}).` }); return; }
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) { res.status(502).json({ error: 'Deepgram sent no token.' }); return; }
    res.json({ token: body.access_token, expiresIn: body.expires_in ?? TOKEN_TTL_SECONDS });
  } catch (err) {
    res.status(502).json({ error: `Could not reach Deepgram: ${(err as Error).message}` });
  }
});
