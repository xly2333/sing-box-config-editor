export function positive(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(name + ' must be finite and positive');
  return value;
}

export function sampleCount() {
  const count = positive('PERF_RUNS', 3);
  if (!Number.isSafeInteger(count)) throw new Error('PERF_RUNS must be a positive integer');
  return count;
}

export function validateSample(m, id, target) {
  if (m?.http !== true || m.workDir !== target.workDir ||
      !m.topology?.includes('mixed:7080') || !m.topology.includes('HongKong-Auto')) {
    throw new Error(id + ': wrong backend or fixture, offline fallback is not a valid sample');
  }
  if (!Number.isSafeInteger(m.entries) || m.entries < 1) throw new Error(id + ': missing LCP entries');
  for (const key of ['lcp', 'fcp', 'content']) {
    if (!Number.isFinite(m[key]) || m[key] <= 0) {
      throw new Error(id + ': invalid ' + key.toUpperCase() + ' sample (expected finite > 0 ms)');
    }
  }
}
