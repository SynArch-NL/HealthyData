export function extractSqlState(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  const code = (error as { code?: unknown }).code;

  if (typeof code === 'string') {
    return code;
  }

  return extractSqlState((error as { cause?: unknown }).cause);
}
