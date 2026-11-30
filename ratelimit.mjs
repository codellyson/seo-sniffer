// Sliding one-minute window per key, held in memory. Backstops the Workers rate limit binding, which is approximate.
export function memoryLimiter(max, windowMs = 60_000, maxKeys = 10_000) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    hits.delete(key);
    hits.set(key, recent);
    if (hits.size > maxKeys) hits.delete(hits.keys().next().value);
    return true;
  };
}
