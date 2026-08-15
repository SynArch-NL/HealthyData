const apiBaseUrl = (process.env.HEALTHYDATA_API_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const runs = positiveInteger(process.env.TRIPLE_BATCH_PERF_RUNS, 5);
const sizes = (process.env.TRIPLE_BATCH_PERF_SIZES ?? '50,500')
  .split(',')
  .map((value) => positiveInteger(value.trim(), 0))
  .filter((value) => value > 0);
const limitsBySize = new Map([
  [50, positiveInteger(process.env.TRIPLE_BATCH_PERF_50_MAX_MS, 1_000)],
  [500, positiveInteger(process.env.TRIPLE_BATCH_PERF_500_MAX_MS, 5_000)],
]);
const failOnThreshold = process.env.TRIPLE_BATCH_PERF_FAIL_ON_THRESHOLD !== 'false';

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

async function main(): Promise<void> {
  if (sizes.length === 0) {
    throw new Error('TRIPLE_BATCH_PERF_SIZES must contain at least one positive batch size.');
  }

  await waitForHealth();
  const benchmarkId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const results = [];

  for (const size of sizes) {
    await postBatch(size, `${benchmarkId}-warmup`);
    const durationsMs = [];

    for (let run = 1; run <= runs; run += 1) {
      durationsMs.push(await postBatch(size, `${benchmarkId}-${run}`));
    }

    const p95Ms = percentile(durationsMs, 0.95);
    const maxMs = Math.max(...durationsMs);
    const thresholdMs = limitsBySize.get(size);
    results.push({
      size,
      runs,
      durationsMs,
      p95Ms,
      maxMs,
      ...(thresholdMs ? { thresholdMs, passed: p95Ms <= thresholdMs } : {}),
    });
  }

  const failed = results.filter((result) => result.passed === false);
  console.log(JSON.stringify({ apiBaseUrl, runs, benchmarkId, results }, null, 2));

  if (failOnThreshold && failed.length > 0) {
    throw new Error(`Triple batch performance threshold exceeded for: ${failed.map((result) => result.size).join(', ')}`);
  }
}

async function waitForHealth(): Promise<void> {
  const response = await fetch(`${apiBaseUrl}/health`);
  if (!response.ok) {
    throw new Error(`HealthyData healthcheck failed with HTTP ${response.status}.`);
  }
}

async function postBatch(size: number, runId: string): Promise<number> {
  const startedAt = performance.now();
  const response = await fetch(`${apiBaseUrl}/triples/batch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'all-or-nothing',
      includeItems: false,
      items: Array.from({ length: size }, (_, index) => ({
        subject: { type: 'uri', value: `https://benchmark.example.org/${runId}/subject/${index}` },
        predicate: { type: 'uri', value: 'https://benchmark.example.org/hasValue' },
        object: { type: 'string', value: `value-${index}` },
      })),
    }),
  });
  const durationMs = Math.round((performance.now() - startedAt) * 10) / 10;
  const body = await response.json() as { succeeded?: number; failed?: number };

  if (!response.ok || body.succeeded !== size || body.failed !== 0) {
    throw new Error(`Triple batch ${size} failed: HTTP ${response.status} ${JSON.stringify(body)}`);
  }

  return durationMs;
}

function percentile(values: number[], percentileValue: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.ceil(sorted.length * percentileValue) - 1;
  return sorted[Math.max(0, index)] ?? 0;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
