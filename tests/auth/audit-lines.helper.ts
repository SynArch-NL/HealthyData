/** A spy on a logger method, as `vi.spyOn` returns it: the arguments and the logger of each call. */
interface LoggerSpy {
  mock: { calls: ReadonlyArray<readonly unknown[]>; contexts: readonly unknown[] };
}

/**
 * The audit lines that a spy on `auditLog` (or on every logger) recorded, as they were written: the
 * first argument of each call by a logger with the context `Audit`.
 */
export function rawAuditLines(spy: LoggerSpy): string[] {
  return spy.mock.calls
    .filter(
      (_, index) =>
        (spy.mock.contexts[index] as { context?: string } | undefined)?.context === 'Audit',
    )
    .map(([line]) => String(line));
}

/** The audit lines of `rawAuditLines`, parsed. */
export function auditLines(spy: LoggerSpy): Record<string, unknown>[] {
  return rawAuditLines(spy).map((line) => JSON.parse(line) as Record<string, unknown>);
}
