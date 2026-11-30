import { auditUrl, fetchPage, memo, normalizeUrl, sitemapUrls, textOf } from './audit.mjs';
import { renderCompare } from './render.mjs';
import { vitals } from './vitals.mjs';

const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#111"/><path d="M8 22l5-6 4 3 7-9" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const files = {
  '/robots.txt': (o) => ['text/plain', `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${o}/sitemap.xml\n`],
  '/sitemap.xml': (o) => ['application/xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${o}/</loc></url></urlset>\n`],
  '/llms.txt': (o) => ['text/plain', `# SEO Sniffer

> Free SEO and AEO checker. Audit one page, scan a whole site from its sitemap, or compare a page with a competitor. Every failed check comes with a fix, and the report can be copied as a prompt for an AI assistant.

## Technical checks
- HTTPS, redirect chain, http to https, www and non-www consistency, response time
- Indexability (meta robots, X-Robots-Tag, robots.txt for the exact path), robots.txt, XML sitemap and whether the page is listed
- Canonical URL and whether it loads, hreflang, mixed content, compression, Cache-Control, HTML size, HSTS

## On-page SEO checks
- Title and meta description length, one H1, heading order, html lang, mobile viewport
- Open Graph tags and image, Twitter card, image alt text, width and height, lazy loading, WebP or AVIF
- Internal links and descriptive link text

## AEO checks (answer engines such as ChatGPT, Perplexity, Gemini and Claude)
- JSON-LD structured data and its required fields, Organization or WebSite schema with logo and sameAs
- Question headings or FAQ schema, and direct answers under each question
- AI answer crawlers (OAI-SearchBot, ChatGPT-User, Claude-SearchBot, PerplexityBot) allowed; training crawlers reported separately
- llms.txt, 300+ words of server-rendered text, H2 sections, lists or tables, published or updated dates

## Also
- Core Web Vitals from Google PageSpeed Insights (real-user and lab data)
- JavaScript rendering check: server HTML compared with the rendered page

## Links
- [SEO Sniffer](${o}/): the checker
- [Check a page](${o}/?u=example.com): page URL in the u parameter
- [Scan a site](${o}/?site=example.com): site in the site parameter
- [Compare two pages](${o}/?a=example.com&b=example.org): pages in the a and b parameters
`],
  '/favicon.svg': () => ['image/svg+xml', favicon],
};

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-robots-tag': 'noindex', ...headers } });

async function linkStatus(u) {
  try {
    let res = await fetch(u, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) });
    if (res.status === 405 || res.status === 403) {
      res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      res.body?.cancel();
    }
    return { url: u, status: res.status, location: res.headers.get('location') };
  } catch (e) {
    return { url: u, status: null, error: e.message };
  }
}

const api = {
  audit: (target, q) => auditUrl(target, { fresh: q.has('fresh') }),
  vitals: (target, q, env) => memo(`vitals:${target}`, () => vitals(target, env?.PSI_API_KEY), { fresh: q.has('fresh') }),
  render: (target, q, env) => (env?.CF_ACCOUNT_ID && env?.CF_BROWSER_TOKEN
    ? memo(`render:${target}`, async () => renderCompare(await fetchPage(target), env), { fresh: q.has('fresh') })
    : { error: 'not configured' }),
  sitemap: async (target) => {
    const origin = new URL(target).origin;
    const { found, urls } = await sitemapUrls(origin, await textOf(`${origin}/robots.txt`), { maxChildren: 10, max: 1000 });
    const list = [...urls].filter((u) => normalizeUrl(u) && new URL(u).hostname.replace(/^www\./, '') === new URL(origin).hostname.replace(/^www\./, ''));
    return { found, total: list.length, urls: list.slice(0, 500) };
  },
};

// page: index.html text; origin: public base URL; limit: optional async () => boolean, false means rate limited; env: secrets.
export async function handle(request, { page, origin, limit, env = {} }) {
  const url = new URL(request.url);
  const name = url.pathname.match(/^\/api\/(audit|vitals|render|sitemap|status)$/)?.[1];
  if (name) {
    if (limit && !(await limit())) return json(429, { error: 'Too many checks. Wait a minute and try again.' }, { 'retry-after': '60' });
    try {
      if (name === 'status') {
        const urls = [...new Set(url.searchParams.getAll('u').map(normalizeUrl).filter(Boolean))].slice(0, 20);
        return json(200, { results: await Promise.all(urls.map(linkStatus)) });
      }
      const target = normalizeUrl(url.searchParams.get('url'));
      if (!target) return json(400, { error: 'Enter a public web address, like example.com or https://example.com/page' });
      return json(200, await api[name](target, url.searchParams, env));
    } catch (e) {
      return json(500, { error: e.message });
    }
  }
  if (files[url.pathname]) {
    const [type, body] = files[url.pathname](origin);
    return new Response(body, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'public, max-age=3600' } });
  }
  if (url.pathname === '/') return new Response(page.replaceAll('{{ORIGIN}}', origin), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
  return new Response('Not found', { status: 404 });
}
