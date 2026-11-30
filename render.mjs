import { extract } from './audit.mjs';

// Loads the page in Cloudflare Browser Rendering (REST API) and compares it with the HTML the server sent.
export async function renderCompare(page, env) {
  if (!env?.CF_ACCOUNT_ID || !env?.CF_BROWSER_TOKEN) return { error: 'not configured' };
  if (!page.html) return { error: page.error || 'no HTML to compare' };
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/browser-rendering/content`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.CF_BROWSER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url: page.finalUrl, gotoOptions: { waitUntil: 'networkidle2', timeout: 30000 } }),
      signal: AbortSignal.timeout(60000),
    });
    const j = await res.json();
    if (!j.success) return { error: j.errors?.[0]?.message || `Browser Rendering HTTP ${res.status}` };
    return compareRendered(page.html, j.result, page.finalUrl);
  } catch (e) {
    return { error: e.message };
  }
}

export function compareRendered(rawHtml, renderedHtml, url) {
  const summary = (f) => ({ words: f.words, title: f.title, h1: f.h1[0] || null, links: f.links.length, h2: f.h2.length });
  const raw = summary(extract(rawHtml, url));
  const rendered = summary(extract(renderedHtml, url));
  const needsJs = rendered.words > Math.max(raw.words * 1.5, raw.words + 150) || (!raw.h1 && !!rendered.h1) || rendered.links > raw.links * 2 + 10;
  return { raw, rendered, needsJs };
}
