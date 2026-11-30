import { test } from 'node:test';
import assert from 'node:assert/strict';
import { robotsAllows, parseRobots, extract, auditPage, schemaProblems, normalizeUrl, suggestJsonLd, memo, auditUrl, FIX } from './audit.mjs';
import { parseVitals } from './vitals.mjs';
import { compareRendered } from './render.mjs';
import { handle } from './app.mjs';

test('robotsAllows: longest rule wins, Allow wins ties, wildcards and $ anchors', () => {
  const r = 'User-agent: *\nDisallow: /admin\nAllow: /admin/public\nDisallow: /*.pdf$\n\nUser-agent: GPTBot\nDisallow: /\n\nSitemap: https://x.com/s.xml';
  assert.equal(robotsAllows(r, 'Googlebot', '/admin/x'), false);
  assert.equal(robotsAllows(r, 'Googlebot', '/admin/public/a'), true);
  assert.equal(robotsAllows(r, 'Googlebot', '/f.pdf'), false);
  assert.equal(robotsAllows(r, 'Googlebot', '/f.pdf?x'), true);
  assert.equal(robotsAllows(r, 'GPTBot', '/'), false);
  assert.equal(robotsAllows(r, 'OAI-SearchBot', '/'), true);
  assert.equal(robotsAllows(null, 'Googlebot', '/'), true);
  assert.deepEqual(parseRobots(r).sitemaps, ['https://x.com/s.xml']);
});

const GOOD = `<html lang="en"><head><title>Light and Cottons Store</title>
  <meta name="description" content="Handmade cotton clothing for kids and adults, shipped across Nigeria every week.">
  <meta name="viewport" content="width=device-width"><link rel="canonical" href="https://x.com/">
  <meta property="og:title" content="x"><meta property="og:image" content="/og.png"><meta name="twitter:card" content="summary">
  <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"x","url":"https://x.com/","logo":"https://x.com/l.png","sameAs":["https://instagram.com/x"]},{"@type":"WebSite","name":"x","url":"https://x.com/"},{"@type":"Article","headline":"h","author":"a","datePublished":"2026-01-01"}]}</script></head>
  <body><h1>Shop</h1><h2>What sizes do you stock?</h2><p>${'We stock every size from newborn to adult XXL in all of our cotton ranges. '.repeat(2)}</p>
  <h2>How long is shipping?</h2><p>Orders ship within two working days and arrive in three to five days anywhere in Nigeria by courier.</p>
  <ul><li>a</li></ul>${'<p>word </p>'.repeat(320)}<a href="/a">Shirts</a><a href="/b">Dresses</a><a href="/c">Kids</a><img src="/a.webp" alt="a" width="1" height="1"></body></html>`;
const CTX = { status: 200, ms: 300, finalUrl: 'https://x.com/', chain: [], robots: 'User-agent: *\nAllow: /', sitemapFound: true, sitemapListed: true, llms: true, httpUpgrade: true, altHost: { pass: true }, ogImageOk: true, imageType: 'image/webp', encoding: 'br', cacheControl: 'max-age=60', htmlBytes: 9000, hsts: 'max-age=31536000' };

test('auditPage gives a complete page 100 in every group', () => {
  const r = auditPage(extract(GOOD, 'https://x.com/'), CTX);
  const failed = Object.values(r.groups).flatMap((g) => g.checks.filter((c) => !c.pass && !c.na && c.weight > 0).map((c) => c.id));
  assert.deepEqual(failed, []);
  assert.equal(r.score, 100);
});

test('auditPage flags a bare page and every failed check carries a fix', () => {
  const r = auditPage(extract('<html><body><div id="root"></div></body></html>', 'https://x.com/'), { ...CTX, robots: null, sitemapFound: false, sitemapListed: null, llms: false, chain: [{ status: 302 }, { status: 301 }], encoding: null, hsts: null });
  assert.ok(r.score < 50, `bare page scored ${r.score}`);
  const fails = Object.values(r.groups).flatMap((g) => g.checks.filter((c) => !c.pass && !c.na));
  assert.ok(fails.some((c) => c.id === 'redirects'));
  for (const c of fails) assert.ok(c.fix, `${c.id} has no fix`);
  for (const id of Object.keys(FIX)) assert.ok(!FIX[id].includes('—'), `${id} fix uses an em dash`);
});

test('answer bots are scored, training bots are not', () => {
  const robots = 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /';
  const r = auditPage(extract(GOOD, 'https://x.com/'), { ...CTX, robots });
  const c = (id) => r.groups.aeo.checks.find((x) => x.id === id);
  assert.equal(c('answer-bots').pass, true);
  assert.equal(c('training-bots').pass, false);
  assert.equal(r.groups.aeo.score, 100);
  const blocked = auditPage(extract(GOOD, 'https://x.com/'), { ...CTX, robots: 'User-agent: OAI-SearchBot\nDisallow: /' });
  assert.equal(blocked.groups.aeo.checks.find((x) => x.id === 'answer-bots').pass, false);
});

test('noindex in X-Robots-Tag and robots.txt path blocks fail indexability', () => {
  const f = extract(GOOD, 'https://x.com/shop');
  assert.equal(auditPage(f, { ...CTX, xRobots: 'noindex' }).groups.tech.checks.find((c) => c.id === 'indexable').pass, false);
  assert.equal(auditPage(f, { ...CTX, finalUrl: 'https://x.com/shop', robots: 'User-agent: *\nDisallow: /shop' }).groups.tech.checks.find((c) => c.id === 'indexable').pass, false);
});

test('extract finds mixed content, generic anchors, skipped headings and hreflang', () => {
  const f = extract('<html><head><link rel="alternate" hreflang="en" href="https://x.com/"><link rel="alternate" hreflang="english" href="https://x.com/e"></head><body><h1>a</h1><h3>b</h3><img src="http://cdn.x.com/a.png"><a href="/p">click here</a></body></html>', 'https://x.com/');
  const r = auditPage(f, CTX);
  const c = (g, id) => r.groups[g].checks.find((x) => x.id === id);
  assert.equal(c('tech', 'mixed').pass, false);
  assert.equal(c('seo', 'anchors').pass, false);
  assert.equal(c('seo', 'heading-order').pass, false);
  assert.match(c('tech', 'hreflang').detail, /bad codes: english/);
});

test('schemaProblems reports missing required fields', () => {
  assert.deepEqual(schemaProblems([{ '@type': 'Product', name: 'x' }, { '@type': 'Article', headline: 'h', author: 'a' }]), ['Product: missing offers or review or aggregateRating', 'Article: missing datePublished']);
});

test('suggestJsonLd builds Organization, WebSite and FAQPage from the page only', () => {
  const f = extract('<html><head><title>Shop | Acme</title></head><body><h2>Do you ship abroad?</h2><p>Yes, we ship to 40 countries.</p><h2>Can I return items?</h2><p>Yes, within 30 days of delivery.</p></body></html>', 'https://acme.com/x');
  const s = suggestJsonLd(f, 'https://acme.com/x');
  const ld = JSON.parse(s.replace(/<\/?script[^>]*>/g, ''));
  assert.deepEqual(ld.map((n) => n['@type']), ['Organization', 'WebSite', 'FAQPage']);
  assert.equal(ld[0].name, 'Acme');
  assert.equal(ld[0].logo, undefined);
  assert.equal(ld[2].mainEntity.length, 2);
});

test('normalizeUrl accepts public pages and rejects internal targets', () => {
  assert.equal(normalizeUrl('kreativekorna.com'), 'https://kreativekorna.com/');
  assert.equal(normalizeUrl('http://Example.com/blog?a=1#top'), 'http://example.com/blog?a=1');
  for (const bad of ['localhost', 'http://127.0.0.1/', 'https://10.0.0.1', 'ftp://x.com', 'https://x.com:8080/', 'https://u:p@x.com', 'file:///etc/passwd', '']) {
    assert.equal(normalizeUrl(bad), null, bad);
  }
});

test('memo caches results, refreshes on fresh and never caches errors', async () => {
  let calls = 0;
  const runner = async (url) => ({ url, n: ++calls });
  await auditUrl('https://c.test/', { runner, now: 1 });
  assert.equal((await auditUrl('https://c.test/', { runner, now: 2 })).cached, true);
  await auditUrl('https://c.test/', { runner, now: 3, fresh: true });
  assert.equal(calls, 2);
  let errs = 0;
  const failing = async () => ({ error: `quota ${++errs}` });
  await memo('e', failing, { now: 1 });
  await new Promise((r) => setTimeout(r));
  assert.equal((await memo('e', failing, { now: 2 })).error, 'quota 2');
});

test('parseVitals reads field and lab data', () => {
  const v = parseVitals({
    loadingExperience: { overall_category: 'FAST', metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2100, category: 'FAST' }, CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 5, category: 'FAST' } } },
    lighthouseResult: { categories: { performance: { score: 0.87 } }, audits: { 'largest-contentful-paint': { displayValue: '2.4 s' }, 'render-blocking-resources': { title: 'Eliminate render-blocking resources', details: { type: 'opportunity', overallSavingsMs: 640 } } } },
  });
  assert.equal(v.performance, 87);
  assert.equal(v.page.cls.value, 0.05);
  assert.equal(v.page.inp, null);
  assert.equal(v.lab.lcp, '2.4 s');
  assert.deepEqual(v.opportunities, [{ title: 'Eliminate render-blocking resources', savingsMs: 640 }]);
});

test('compareRendered flags pages whose content needs JavaScript', () => {
  const raw = '<html><body><div id="root"></div></body></html>';
  const rendered = `<html><body><h1>Shop</h1>${'<p>word </p>'.repeat(400)}</body></html>`;
  assert.equal(compareRendered(raw, rendered, 'https://x.com/').needsJs, true);
  assert.equal(compareRendered(rendered, rendered, 'https://x.com/').needsJs, false);
});

test('handle rejects internal targets and reports Browser Rendering as not configured', async () => {
  const call = (path, env) => handle(new Request(`https://s.test${path}`), { page: '', origin: 'https://s.test', env }).then((r) => r.json());
  assert.match((await call('/api/audit?url=http://169.254.169.254/')).error, /public web address/);
  assert.deepEqual((await call('/api/status?u=http://127.0.0.1/')).results, []);
  assert.equal((await call('/api/render?url=example.com', {})).error, 'not configured');
});

test('compression is skipped, not failed, when the runtime hides Content-Encoding', () => {
  const r = auditPage(extract(GOOD, 'https://x.com/'), { ...CTX, encoding: null, encodingHidden: true });
  assert.equal(r.groups.tech.checks.find((c) => c.id === 'compression').na, true);
  assert.equal(r.groups.tech.score, 100);
});
