/**
 * One queue for every background Claude job (document analyses, Alexandria
 * pastes). Each is a separate Claude process; running several at once would
 * only slow them all down and burn through the usage window faster, so they go
 * one at a time, in order. A job that throws never stops the ones behind it.
 * Jobs live in memory — anything cut off by a restart is marked interrupted at
 * startup by whichever store owns it.
 */
let tail: Promise<unknown> = Promise.resolve();

export function enqueue(job: () => Promise<void>): void {
  tail = tail.then(job, job);
}

/** Resolves once everything queued so far has finished — for tests. */
export const whenIdle = (): Promise<unknown> => tail;
