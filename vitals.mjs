// Core Web Vitals from Google PageSpeed Insights: real-user (CrUX) field data plus a Lighthouse lab run.
const PSI = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

export function parseVitals(j) {
  const field = (src) => {
    const m = src?.metrics;
    if (!m) return null;
    const pick = (k, scale = 1) => (m[k] ? { value: m[k].percentile / scale, category: m[k].category } : null);
    return { lcp: pick('LARGEST_CONTENTFUL_PAINT_MS'), inp: pick('INTERACTION_TO_NEXT_PAINT'), cls: pick('CUMULATIVE_LAYOUT_SHIFT_SCORE', 100), overall: src.overall_category || null };
  };
  const audits = j.lighthouseResult?.audits || {};
  const lab = (id) => audits[id]?.displayValue || null;
  const perf = j.lighthouseResult?.categories?.performance?.score;
  return {
    performance: perf == null ? null : Math.round(perf * 100),
    page: field(j.loadingExperience),
    origin: field(j.originLoadingExperience),
    lab: { fcp: lab('first-contentful-paint'), lcp: lab('largest-contentful-paint'), tbt: lab('total-blocking-time'), cls: lab('cumulative-layout-shift'), si: lab('speed-index') },
    opportunities: Object.values(audits)
      .filter((a) => a.details?.type === 'opportunity' && (a.details.overallSavingsMs || 0) >= 100)
      .sort((a, b) => b.details.overallSavingsMs - a.details.overallSavingsMs)
      .slice(0, 6)
      .map((a) => ({ title: a.title, savingsMs: Math.round(a.details.overallSavingsMs) })),
  };
}

export async function vitals(url, key) {
  const q = new URLSearchParams({ url, strategy: 'mobile', category: 'performance' });
  if (key) q.set('key', key);
  try {
    const res = await fetch(`${PSI}?${q}`, { signal: AbortSignal.timeout(90000) });
    const j = await res.json();
    if (!res.ok) return { error: j.error?.message || `PageSpeed Insights HTTP ${res.status}` };
    return parseVitals(j);
  } catch (e) {
    return { error: e.message };
  }
}
