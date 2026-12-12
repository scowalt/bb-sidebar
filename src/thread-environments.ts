/** The fields of a bb thread row that name the environments it works in. */
interface ThreadEnvironments {
  environmentId: string | null;
  /** bb 0.52 and later. */
  workEnvironmentIds?: readonly string[];
}

/**
 * Every environment a thread works in: the one it runs in, then the ones it
 * made or had attached. A thread whose agent runs on the bb server runs in
 * none and works only in the others.
 */
export function threadEnvironmentIds(thread: ThreadEnvironments): string[] {
  // Fallback: delete `?? []` when engines.bb reaches >=0.52.0.
  const work = thread.workEnvironmentIds ?? [];
  return [...new Set(thread.environmentId ? [thread.environmentId, ...work] : work)];
}
