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

export function extractSqlConstraint(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }

  const constraint = (error as { constraint?: unknown }).constraint;

  if (typeof constraint === 'string') {
    return constraint;
  }

  return extractSqlConstraint((error as { cause?: unknown }).cause);
}

export function isUniqueViolation(
  error: unknown,
  expectedConstraint?: string,
): boolean {
  const sqlState = extractSqlState(error);

  if (sqlState !== '23505') {
    return false;
  }

  if (!expectedConstraint) {
    return true;
  }

  return extractSqlConstraint(error) === expectedConstraint;
}
