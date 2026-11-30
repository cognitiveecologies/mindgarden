import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from './api.ts';
import { applyMessage, listenUrl } from './dictation.ts';

export type DictationStatus = 'idle' | 'connecting' | 'listening' | 'stopping';

/** Left running, the microphone bills by the minute. Nobody dictates for longer than this in one breath. */
const MAX_SECONDS = 300;
/** How long to wait for Deepgram to hand back its last words before closing on it. */
const FLUSH_GRACE_MS = 2500;

/** Prefer Opus-in-WebM (Chrome, Firefox); Safari only offers MP4. Deepgram sniffs the container. */
function recorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
}

export function dictationSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    // getUserMedia is withheld outside https and localhost, so the phone on the
    // LAN address gets no microphone — say so rather than failing silently.
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined'
  );
}

/**
 * Speech in, text out. Microphone → MediaRecorder → Deepgram over a socket
 * opened with a token the server minted, so the account key stays server-side.
 *
 * `onFinal` is called once per settled segment; `interim` is the live guess for
 * whatever is being said right now, to show but not to keep.
 */
export function useDictation({ language, onFinal }: { language: string; onFinal: (text: string) => void }) {
  const [status, setStatus] = useState<DictationStatus>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);

  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  const socket = useRef<WebSocket | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const interimRef = useRef('');
  const timers = useRef<number[]>([]);
  /** Bumped by every start, so a slow token fetch from a cancelled attempt cannot open a socket. */
  const attempt = useRef(0);

  const release = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
    recorder.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    const ws = socket.current;
    socket.current = null;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
  }, []);

  /** Whatever was still tentative when the socket ended is better kept than dropped. */
  const finish = useCallback(() => {
    if (interimRef.current) onFinalRef.current(interimRef.current);
    interimRef.current = '';
    setInterim('');
    release();
    setStatus('idle');
  }, [release]);

  const stop = useCallback(() => {
    const ws = socket.current;
    const rec = recorder.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !rec) {
      attempt.current += 1;
      finish();
      return;
    }
    setStatus('stopping');
    for (const t of timers.current) window.clearTimeout(t);

    // The recorder emits one last chunk on stop; only after it is sent do we ask
    // Deepgram to settle what it has and hang up. Closing first loses the last words.
    rec.onstop = () => {
      stream.current?.getTracks().forEach((track) => track.stop());
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'Finalize' }));
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      }
      timers.current = [window.setTimeout(finish, FLUSH_GRACE_MS)];
    };
    rec.stop();
  }, [finish]);

  const start = useCallback(async () => {
    if (status !== 'idle') return;
    if (!dictationSupported()) {
      setError('This browser cannot reach the microphone here. It needs https, or localhost.');
      return;
    }

    const mine = ++attempt.current;
    setError(null);
    setStatus('connecting');

    try {
      const [media, grant] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }),
        api.dictationToken(),
      ]);
      if (attempt.current !== mine) { media.getTracks().forEach((t) => t.stop()); return; }
      stream.current = media;

      const ws = new WebSocket(listenUrl(language), ['bearer', grant.token]);
      socket.current = ws;

      ws.onopen = () => {
        const rec = new MediaRecorder(media, { mimeType: recorderMime() });
        recorder.current = rec;
        rec.ondataavailable = (event) => {
          if (event.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(event.data);
        };
        rec.start(250);
        setStatus('listening');
        timers.current = [window.setTimeout(stop, MAX_SECONDS * 1000)];
      };

      ws.onmessage = (event) => {
        const next = applyMessage(interimRef.current, event.data);
        interimRef.current = next.interim;
        setInterim(next.interim);
        if (next.committed) onFinalRef.current(next.committed);
      };

      ws.onerror = () => setError('Dictation dropped. Check DEEPGRAM_API_KEY, and that the key has Member scope.');
      ws.onclose = () => { if (socket.current === ws) finish(); };
    } catch (err) {
      release();
      setStatus('idle');
      const name = (err as Error).name;
      setError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'The microphone is blocked for this page. Allow it in the browser and try again.'
          : name === 'NotFoundError'
            ? 'No microphone found.'
            : (err as Error).message,
      );
    }
  }, [status, language, stop, finish, release]);

  // Leaving the lesson (or switching class) must not leave the microphone open.
  useEffect(() => () => { attempt.current += 1; release(); }, [release]);

  return {
    status,
    interim,
    error,
    listening: status === 'listening',
    start,
    stop,
    toggle: () => (status === 'idle' ? void start() : status === 'listening' ? stop() : undefined),
  };
}
