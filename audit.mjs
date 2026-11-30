// shortcut: regex HTML parsing of the server-sent page; content built by JavaScript only shows up in the render check.
export const UA = 'Mozilla/5.0 (compatible; seo-sniffer/1.0)';
export const ANSWER_BOTS = ['OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User'];
export const TRAINING_BOTS = ['GPTBot', 'ClaudeBot', 'Google-Extended', 'CCBot', 'Applebot-Extended', 'meta-externalagent', 'Bytespider'];
const GENERIC_ANCHORS = new Set(['click here', 'here', 'read more', 'learn more', 'more', 'this', 'link', 'click', 'details', 'see more']);

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(2).find((v) => v != null) ?? null;
const tags = (html, name) => html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) || [];
const meta = (html, key) => {
  const t = tags(html, 'meta').find((m) => [attr(m, 'name'), attr(m, 'property')].some((v) => v?.toLowerCase() === key));
  return t ? decode(attr(t, 'content') || '') : null;
};
const text = (html) => decode(html.replace(/<[^>]+>/g, ' '));
const inner = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'gi'))].map((m) => text(m[1]));
const wordCount = (s) => s.split(' ').filter((w) => /\w/.test(w)).length;
const sameUrl = (a, b) => a.replace(/\/$/, '') === b.replace(/\/$/, '');
const bareHost = (h) => h.toLowerCase().replace(/^www\./, '');

// ---------- robots.txt ----------

export function parseRobots(robots) {
  const groups = [];
  const sitemaps = [];
  let cur = null;
  for (const raw of String(robots || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '');
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (key === 'user-agent') {
      if (!cur || cur.rules.length) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
    } else if (cur && (key === 'disallow' || key === 'allow')) cur.rules.push([key, v]);
    else if (key === 'sitemap' && v) sitemaps.push(v);
  }
  return { groups, sitemaps };
}

const ruleMatches = (pattern, path) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*').replace(/\\\$$/, '$')}`).test(path);

// Longest matching rule wins, Allow wins a tie (Google's documented behaviour).
export function robotsAllows(robots, bot, path = '/') {
  const { groups } = parseRobots(robots);
  const name = bot.toLowerCase();
  let pick = groups.filter((g) => g.agents.includes(name));
  if (!pick.length) pick = groups.filter((g) => g.agents.includes('*'));
  let best = null;
  for (const [k, v] of pick.flatMap((g) => g.rules)) {
    if (!v || !ruleMatches(v, path)) continue;
    if (!best || v.length > best[1].length || (v.length === best[1].length && k === 'allow')) best = [k, v];
  }
  return !best || best[0] === 'allow';
}

// ---------- page facts ----------

export function nodesOf(ld) {
  const nodes = [];
  const walk = (n) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object') return;
    if (n['@type']) nodes.push(n);
    Object.values(n).forEach(walk);
  };
  walk(ld);
  return nodes;
}
const typesOf = (n) => [].concat(n['@type']).map(String);

export function extract(html, pageUrl) {
  const head = html.match(/<head\b[\s\S]*?<\/head>/i)?.[0] || html;
  const body = html.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ');
  const base = new URL(pageUrl);
  const abs = (h) => { if (!h) return null; try { return new URL(decode(h), base).href; } catch { return null; } };
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].flatMap((m) => {
    try { return [JSON.parse(m[1].trim())]; } catch { return []; }
  });
  const nodes = nodesOf(ld);
  const links = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].flatMap((m) => {
    const open = `<a ${m[1]}>`;
    const href = attr(open, 'href');
    if (!href || /^(#|mailto:|tel:|javascript:|sms:)/i.test(href.trim())) return [];
    const u = abs(href);
    if (!u || !/^https?:/.test(u)) return [];
    const host = new URL(u).hostname;
    return [{ href: u.split('#')[0], text: text(m[2]) || attr(open, 'aria-label') || attr(open, 'title') || '', internal: bareHost(host) === bareHost(base.hostname) }];
  });
  const linkRel = (rel) => tags(head, 'link').filter((t) => (attr(t, 'rel') || '').toLowerCase().split(/\s+/).includes(rel));
  const answers = body.split(/(?=<h[1-6]\b)/i).flatMap((part) => {
    const h = part.match(/^<h([23])\b[^>]*>([\s\S]*?)<\/h\1>/i);
    if (!h || !text(h[2]).endsWith('?')) return [];
    const p = part.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
    return [{ question: text(h[2]), answer: p ? text(p[1]) : '' }];
  });
  const mixedTags = ['img', 'script', 'iframe', 'source', 'video', 'audio'].flatMap((n) => tags(html, n).map((t) => attr(t, 'src')))
    .concat(linkRel('stylesheet').map((t) => attr(t, 'href')));
  return {
    title: inner(head, 'title')[0] || '',
    description: meta(head, 'description') || '',
    h1: inner(body, 'h1'),
    h2: inner(body, 'h2'),
    headingLevels: [...body.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1])),
    lang: html.match(/<html\b[^>]*\blang\s*=\s*["']?([\w-]+)/i)?.[1] || null,
    viewport: meta(head, 'viewport'),
    robotsMeta: meta(head, 'robots') || '',
    canonical: abs(attr(linkRel('canonical')[0] || '', 'href')),
    siteName: meta(head, 'og:site_name'),
    ogTitle: meta(head, 'og:title'),
    ogImage: abs(meta(head, 'og:image')),
    twitterCard: meta(head, 'twitter:card'),
    hreflang: linkRel('alternate').filter((t) => attr(t, 'hreflang')).map((t) => ({ lang: attr(t, 'hreflang'), href: abs(attr(t, 'href')) })),
    images: tags(body, 'img').map((t) => ({ src: abs(attr(t, 'src') || attr(t, 'data-src')), alt: attr(t, 'alt'), width: attr(t, 'width'), height: attr(t, 'height'), loading: attr(t, 'loading') })),
    links,
    words: wordCount(text(body)),
    ldCount: ld.length,
    nodes,
    types: [...new Set(nodes.flatMap(typesOf))],
    answers,
    lists: (body.match(/<(ul|ol)\b/gi) || []).length,
    tables: (body.match(/<table\b/gi) || []).length,
    dated: nodes.some((n) => n.dateModified || n.datePublished) || !!meta(head, 'article:modified_time') || !!meta(head, 'article:published_time') || /<time\b[^>]*datetime=/i.test(body),
    mixed: base.protocol === 'https:' ? [...new Set(mixedTags.filter((s) => /^http:\/\//i.test(s || '')))] : [],
  };
}

// ---------- structured data rules ----------

const has = (o, path) => path.split('|').some((alt) => {
  const v = alt.split('.').reduce((x, k) => (x == null ? x : Array.isArray(x) ? x[0]?.[k] : x[k]), o);
  return v != null && v !== '' && !(Array.isArray(v) && !v.length);
});
const ARTICLE = ['headline', 'author', 'datePublished'];
export const REQUIRED = {
  Product: ['name', 'offers|review|aggregateRating'],
  Article: ARTICLE, BlogPosting: ARTICLE, NewsArticle: ARTICLE,
  Organization: ['name', 'url'], LocalBusiness: ['name', 'address'], WebSite: ['name', 'url'],
  FAQPage: ['mainEntity'], BreadcrumbList: ['itemListElement'],
  Event: ['name', 'startDate', 'location'], Recipe: ['name', 'image', 'recipeIngredient'],
  Review: ['author', 'reviewRating', 'itemReviewed'], VideoObject: ['name', 'thumbnailUrl', 'uploadDate'],
  JobPosting: ['title', 'description', 'datePosted', 'hiringOrganization'],
};
export function schemaProblems(nodes) {
  return nodes.flatMap((n) => typesOf(n).flatMap((t) => (REQUIRED[t] || []).filter((f) => !has(n, f)).map((f) => `${t}: missing ${f.replace(/\|/g, ' or ')}`)));
}
const ENTITY_TYPES = ['Organization', 'LocalBusiness', 'Corporation', 'Store', 'OnlineStore', 'NGO', 'EducationalOrganization', 'ProfessionalService'];

// ---------- fixes (used in the UI and in the AI prompt) ----------

export const FIX = {
  https: 'Serve the page over HTTPS with a 200 status and a valid certificate.',
  redirects: 'Link straight to the final URL and make any remaining redirect a single 301.',
  'http-https': 'Redirect every http:// request to the same https:// URL with a 301.',
  host: 'Pick www or non-www and 301 the other host to it.',
  speed: 'Cut server response time: cache HTML at the edge, reduce server work before the first byte.',
  indexable: 'Remove noindex from the meta robots tag or X-Robots-Tag header, and unblock the path for Googlebot in robots.txt.',
  robots: 'Add /robots.txt that allows crawling and lists the sitemap.',
  sitemap: 'Publish an XML sitemap and list it in robots.txt with a Sitemap: line.',
  'sitemap-listed': 'Add this page\'s canonical URL to the XML sitemap.',
  canonical: 'Add <link rel="canonical" href="..."> pointing to the preferred URL of this page.',
  'canonical-valid': 'Point the canonical URL at a page that returns 200 directly, without redirects.',
  hreflang: 'Use valid language codes, include a self-referencing hreflang link and an x-default.',
  mixed: 'Load every image, script, stylesheet and iframe over https://.',
  compression: 'Enable Brotli or gzip compression for HTML.',
  cache: 'Send a Cache-Control header for the HTML response.',
  'html-size': 'Reduce the HTML size: remove inline data, unused markup and large inline scripts.',
  hsts: 'Send a Strict-Transport-Security header, for example max-age=31536000; includeSubDomains.',
  title: 'Write a unique title of 30 to 60 characters with the main topic first and the brand last.',
  description: 'Write a meta description of 120 to 160 characters that states what the page offers and why to click.',
  h1: 'Use exactly one H1 that states the page topic.',
  'heading-order': 'Keep heading levels in order: H1, then H2, then H3, without skipping a level.',
  lang: 'Add a lang attribute to the <html> tag, for example lang="en".',
  viewport: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
  og: 'Add og:title, og:description and og:image meta tags.',
  'og-image': 'Point og:image at a reachable PNG or JPG of at least 1200x630 pixels.',
  twitter: 'Add <meta name="twitter:card" content="summary_large_image">.',
  alt: 'Give every meaningful image descriptive alt text, and empty alt="" to decorative ones.',
  'img-size': 'Set width and height attributes on images so the layout does not jump while loading.',
  'img-lazy': 'Add loading="lazy" to images below the fold.',
  'img-format': 'Serve images as WebP or AVIF.',
  'internal-links': 'Link to related pages on the same site with descriptive anchor text.',
  anchors: 'Replace vague link text like "click here" with words that describe the destination.',
  schema: 'Add JSON-LD structured data describing the page and the organisation behind it.',
  'schema-valid': 'Fill in the required properties for each structured data type listed.',
  entity: 'Add Organization (or LocalBusiness) and WebSite JSON-LD with name and url.',
  'entity-details': 'Add a logo and sameAs links (social profiles, Wikipedia, Crunchbase) to the Organization JSON-LD.',
  faq: 'Add a FAQ section with real customer questions as H2 or H3 headings, and FAQPage JSON-LD.',
  answers: 'Follow each question heading with a direct 40 to 80 word answer in the first paragraph.',
  'answer-bots': 'Allow OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot and Perplexity-User in robots.txt.',
  'training-bots': 'Optional: allow AI training crawlers in robots.txt if you want your content used to train models.',
  llms: 'Publish /llms.txt: a Markdown summary of the site with links to its key pages.',
  content: 'Put at least 300 words of useful text in the server-rendered HTML.',
  structure: 'Split the content into sections with at least two descriptive H2 headings.',
  lists: 'Use bullet lists or tables for steps, features and comparisons.',
  dates: 'Show when the content was published or updated, and add datePublished and dateModified to the JSON-LD.',
};

// ---------- scoring ----------

function group(checks) {
  const scored = checks.filter((c) => !c.na && c.weight > 0);
  const total = scored.reduce((n, c) => n + c.weight, 0);
  const got = scored.reduce((n, c) => n + (c.pass ? c.weight : 0), 0);
  return { score: total ? Math.round((got / total) * 100) : 100, checks };
}

const len = (s, lo, hi) => s.length >= lo && s.length <= hi;
const pct = (part, all) => (all ? part / all : 1);

export function auditPage(f, ctx) {
  const c = (id, label, weight, pass, detail = null, na = false) => ({ id, label, weight, pass: !!pass, detail, na, fix: FIX[id] });
  const path = (() => { try { const u = new URL(ctx.finalUrl); return u.pathname + u.search; } catch { return '/'; } })();
  const noindex = `${f.robotsMeta} ${ctx.xRobots || ''}`.toLowerCase().includes('noindex');
  const googleOk = robotsAllows(ctx.robots, 'Googlebot', path);
  const answerBlocked = ANSWER_BOTS.filter((b) => !robotsAllows(ctx.robots, b, path));
  const trainingBlocked = TRAINING_BOTS.filter((b) => !robotsAllows(ctx.robots, b, path));
  const chain = ctx.chain || [];
  const levels = f.headingLevels;
  const skipped = levels.some((l, i) => i > 0 && l > levels[i - 1] + 1);
  const imgs = f.images.filter((i) => i.src);
  const sized = imgs.filter((i) => i.width && i.height).length;
  const generic = [...new Set(f.links.filter((l) => GENERIC_ANCHORS.has(l.text.toLowerCase())).map((l) => l.text.toLowerCase()))];
  const internal = new Set(f.links.filter((l) => l.internal).map((l) => l.href)).size;
  const problems = schemaProblems(f.nodes);
  const entity = f.nodes.find((n) => typesOf(n).some((t) => ENTITY_TYPES.includes(t)));
  const hasEntity = entity || f.types.includes('WebSite');
  const answered = f.answers.filter((a) => wordCount(a.answer) >= 15 && wordCount(a.answer) <= 150).length;
  const badLang = f.hreflang.filter((h) => !/^(x-default|[a-z]{2,3}(-([a-z]{2}|\d{3}|[a-z]{4}))?)$/i.test(h.lang || ''));
  const selfRef = f.hreflang.some((h) => h.href && [ctx.finalUrl, f.canonical].includes(h.href));
  const canonicalSelf = f.canonical && ctx.finalUrl && sameUrl(f.canonical, ctx.finalUrl);

  const tech = group([
    c('https', 'Loads over HTTPS with status 200', 3, ctx.status === 200 && ctx.finalUrl?.startsWith('https:'), ctx.status ? `HTTP ${ctx.status}` : 'no response'),
    c('redirects', 'At most one permanent redirect', 2, chain.length <= 1 && chain.every((r) => [301, 308].includes(r.status)), chain.length ? `${chain.length} hop${chain.length > 1 ? 's' : ''}: ${chain.map((r) => r.status).join(' → ')}` : 'no redirects'),
    c('http-https', 'http:// redirects to https://', 2, ctx.httpUpgrade, ctx.httpUpgrade == null ? 'could not test' : null, ctx.httpUpgrade == null),
    c('host', 'One host: www and non-www agree', 1, ctx.altHost?.pass, ctx.altHost?.detail, !ctx.altHost),
    c('speed', 'Page responds in under 1.5 s', 1, ctx.ms < 1500, ctx.ms != null ? `${ctx.ms} ms from the checker` : null),
    c('indexable', 'Indexable by search engines', 3, !noindex && googleOk, noindex ? 'noindex set' : googleOk ? null : 'robots.txt blocks Googlebot for this path'),
    c('robots', 'robots.txt present', 1, ctx.robots != null),
    c('sitemap', 'XML sitemap found', 2, ctx.sitemapFound),
    c('sitemap-listed', 'Page is listed in the sitemap', 1, ctx.sitemapListed, ctx.sitemapListed == null ? 'sitemap not readable' : null, ctx.sitemapListed == null),
    c('canonical', 'Canonical URL set', 1, f.canonical, f.canonical ? (canonicalSelf ? 'points to itself' : `points to ${f.canonical}`) : 'missing'),
    c('canonical-valid', 'Canonical URL loads with 200', 2, canonicalSelf || ctx.canonicalStatus === 200, canonicalSelf ? null : ctx.canonicalStatus ? `HTTP ${ctx.canonicalStatus}` : 'unreachable', !f.canonical),
    c('hreflang', 'hreflang tags valid', 1, !badLang.length && selfRef, f.hreflang.length ? [badLang.length && `bad codes: ${badLang.map((h) => h.lang).join(', ')}`, !selfRef && 'no self reference', !f.hreflang.some((h) => h.lang === 'x-default') && 'no x-default'].filter(Boolean).join('; ') || `${f.hreflang.length} languages` : 'not used', !f.hreflang.length),
    c('mixed', 'No mixed http:// content', 2, !f.mixed.length, f.mixed.length ? `${f.mixed.length} insecure: ${f.mixed.slice(0, 3).join(', ')}` : null, !ctx.finalUrl?.startsWith('https:')),
    c('compression', 'HTML compressed (Brotli or gzip)', 1, /br|gzip|zstd|deflate/i.test(ctx.encoding || ''), ctx.encoding || 'not compressed', ctx.encodingHidden),
    c('cache', 'Cache-Control header set', 1, ctx.cacheControl, ctx.cacheControl || 'missing'),
    c('html-size', 'HTML under 1 MB', 1, ctx.htmlBytes < 1_000_000, ctx.htmlBytes != null ? `${Math.round(ctx.htmlBytes / 1024)} KB` : null),
    c('hsts', 'Strict-Transport-Security header', 1, ctx.hsts, ctx.hsts || 'missing', !ctx.finalUrl?.startsWith('https:')),
  ]);

  const seo = group([
    c('title', 'Title 10–60 characters', 3, len(f.title, 10, 60), f.title ? `${f.title.length} chars: ${f.title}` : 'missing'),
    c('description', 'Meta description 50–160 characters', 2, len(f.description, 50, 160), f.description ? `${f.description.length} chars` : 'missing'),
    c('h1', 'Exactly one H1', 2, f.h1.length === 1, f.h1.length === 1 ? f.h1[0] : `${f.h1.length} found`),
    c('heading-order', 'Heading levels in order', 1, !skipped, skipped ? `order: ${levels.slice(0, 12).map((l) => `H${l}`).join(' ')}` : null, !levels.length),
    c('lang', 'HTML lang attribute', 1, f.lang, f.lang),
    c('viewport', 'Mobile viewport', 1, f.viewport),
    c('og', 'Open Graph title and image', 1, f.ogTitle && f.ogImage, [!f.ogTitle && 'no og:title', !f.ogImage && 'no og:image'].filter(Boolean).join(', ') || null),
    c('og-image', 'Open Graph image loads', 1, ctx.ogImageOk, ctx.ogImageOk ? null : 'not reachable or not an image', !f.ogImage),
    c('twitter', 'Twitter card tag', 1, f.twitterCard, f.twitterCard),
    c('alt', 'Images have alt text', 1, pct(imgs.filter((i) => i.alt != null).length, imgs.length) >= 0.9, imgs.length ? `${imgs.filter((i) => i.alt != null).length} of ${imgs.length}` : 'no images', !imgs.length),
    c('img-size', 'Images have width and height', 1, pct(sized, imgs.length) >= 0.9, `${sized} of ${imgs.length}`, !imgs.length),
    c('img-lazy', 'Below-the-fold images lazy-load', 1, imgs.some((i) => (i.loading || '').toLowerCase() === 'lazy'), null, imgs.length <= 3),
    c('img-format', 'Images served as WebP or AVIF', 1, /webp|avif|svg/i.test(ctx.imageType || ''), ctx.imageType ? `first image: ${ctx.imageType}` : null, !ctx.imageType),
    c('internal-links', 'Links to other pages on the site', 1, internal >= 3, `${internal} internal, ${new Set(f.links.filter((l) => !l.internal).map((l) => l.href)).size} external`),
    c('anchors', 'Descriptive link text', 1, !generic.length, generic.length ? `vague: ${generic.join(', ')}` : null, !f.links.length),
  ]);

  const aeo = group([
    c('schema', 'Structured data (JSON-LD)', 3, f.ldCount, f.types.length ? f.types.slice(0, 8).join(', ') : 'none'),
    c('schema-valid', 'Structured data has required fields', 2, !problems.length, problems.slice(0, 4).join('; ') || null, !f.ldCount),
    c('entity', 'Organization or WebSite schema', 2, hasEntity),
    c('entity-details', 'Organization has logo and sameAs', 1, entity && has(entity, 'logo') && has(entity, 'sameAs'), entity ? [!has(entity, 'logo') && 'no logo', !has(entity, 'sameAs') && 'no sameAs'].filter(Boolean).join(', ') || null : null, !entity),
    c('faq', 'Question headings or FAQ schema', 2, f.types.includes('FAQPage') || f.answers.length >= 2, `${f.answers.length} question headings`),
    c('answers', 'Questions answered in the next paragraph', 2, pct(answered, f.answers.length) >= 0.5, `${answered} of ${f.answers.length}`, !f.answers.length),
    c('answer-bots', 'AI answer engines allowed', 3, !answerBlocked.length, answerBlocked.length ? `blocks ${answerBlocked.join(', ')}` : null),
    c('training-bots', 'AI training crawlers allowed (not scored)', 0, !trainingBlocked.length, trainingBlocked.length ? `blocks ${trainingBlocked.join(', ')}` : null),
    c('llms', 'llms.txt present', 1, ctx.llms),
    c('content', 'At least 300 words in the HTML', 2, f.words >= 300, `${f.words} words`),
    c('structure', 'At least two H2 sections', 1, f.h2.length >= 2, `${f.h2.length} found`),
    c('lists', 'Lists or tables', 1, f.lists + f.tables > 0, `${f.lists} lists, ${f.tables} tables`),
    c('dates', 'Published or updated date', 1, f.dated),
  ]);

  return { score: Math.round((tech.score + seo.score + aeo.score) / 3), groups: { tech, seo, aeo } };
}

// ---------- ready-made JSON-LD ----------

export function suggestJsonLd(f, finalUrl) {
  const origin = new URL(finalUrl).origin;
  const name = f.siteName || f.title.split(/\s[|\-–·]\s/).pop()?.trim() || new URL(finalUrl).hostname;
  const out = [];
  if (!f.nodes.some((n) => typesOf(n).some((t) => ENTITY_TYPES.includes(t)))) out.push({ '@context': 'https://schema.org', '@type': 'Organization', name, url: `${origin}/` });
  if (!f.types.includes('WebSite')) out.push({ '@context': 'https://schema.org', '@type': 'WebSite', name, url: `${origin}/` });
  const qa = f.answers.filter((a) => wordCount(a.answer) >= 5);
  if (!f.types.includes('FAQPage') && qa.length >= 2) {
    out.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: qa.map((a) => ({ '@type': 'Question', name: a.question, acceptedAnswer: { '@type': 'Answer', text: a.answer } })) });
  }
  return out.length ? `<script type="application/ld+json">\n${JSON.stringify(out.length === 1 ? out[0] : out, null, 2)}\n</script>` : null;
}

// ---------- fetching ----------

// Public http(s) URLs with a real hostname only: no bare IPs, no localhost, no ports, no other schemes.
export function normalizeUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const ok = ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.port && host.length <= 253
    && /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*\.[a-z][a-z0-9-]*[a-z0-9]$/.test(host);
  if (!ok) return null;
  u.hash = '';
  return u.href;
}

const get = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(init.timeout || 10000), headers: { 'user-agent': UA, ...init.headers } });

export async function follow(url, init = {}) {
  const chain = [];
  let cur = url;
  for (let i = 0; i < 8; i++) {
    const res = await get(cur, { ...init, redirect: 'manual' });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      res.body?.cancel();
      chain.push({ url: cur, status: res.status });
      const next = normalizeUrl(new URL(loc, cur).href);
      if (!next) throw new Error('redirects to a non-public address');
      cur = next;
      continue;
    }
    return { res, chain, finalUrl: cur };
  }
  throw new Error('too many redirects');
}

export async function textOf(url, max = 500_000) {
  try {
    const { res } = await follow(url);
    if (!res.ok) { res.body?.cancel(); return null; }
    const t = (await res.text()).slice(0, max);
    return /<html\b/i.test(t.slice(0, 2000)) ? null : t;
  } catch {
    return null;
  }
}

async function status(url, init = {}) {
  try {
    const res = await get(url, { redirect: 'manual', ...init });
    res.body?.cancel();
    return res;
  } catch {
    return null;
  }
}

export async function fetchPage(url) {
  try {
    const t0 = Date.now();
    const { res, chain, finalUrl } = await follow(url, { timeout: 12000, headers: { accept: 'text/html', 'accept-encoding': 'br, gzip' } });
    const ms = Date.now() - t0;
    const h = (k) => res.headers.get(k);
    const isHtml = /html/i.test(h('content-type') || '');
    const html = isHtml ? (await res.text()).slice(0, 3_000_000) : (res.body?.cancel(), '');
    return {
      html, ms, chain, finalUrl, status: res.status,
      // Cloudflare Workers decompress fetched responses and drop Content-Encoding, so compression can't be seen there.
      encodingHidden: !h('content-encoding') && globalThis.navigator?.userAgent === 'Cloudflare-Workers',
      xRobots: h('x-robots-tag') || '', encoding: h('content-encoding'), cacheControl: h('cache-control'), hsts: h('strict-transport-security'),
      htmlBytes: new TextEncoder().encode(html).length,
      error: isHtml ? null : `not an HTML page (HTTP ${res.status})`,
    };
  } catch (e) {
    return { error: e.cause?.code || e.message };
  }
}

const locs = (xml) => [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decode(m[1]));

export async function sitemapUrls(origin, robots, { maxChildren = 3, max = 5000 } = {}) {
  const roots = parseRobots(robots).sitemaps.filter((s) => normalizeUrl(s));
  if (!roots.length) roots.push(`${origin}/sitemap.xml`);
  const urls = new Set();
  let found = false;
  for (const root of roots.slice(0, 2)) {
    const xml = await textOf(root, 5_000_000);
    if (!xml || !/<(urlset|sitemapindex)\b/i.test(xml)) continue;
    found = true;
    if (/<sitemapindex\b/i.test(xml)) {
      for (const child of locs(xml).filter((u) => normalizeUrl(u)).slice(0, maxChildren)) {
        const c = await textOf(child, 5_000_000);
        if (c) locs(c).forEach((u) => urls.size < max && urls.add(u));
      }
    } else locs(xml).forEach((u) => urls.size < max && urls.add(u));
  }
  return { found, urls };
}


export async function audit(page) {
  if (!page.html) return { error: page.error || 'no HTML to audit' };
  const f = extract(page.html, page.finalUrl);
  const u = new URL(page.finalUrl);
  const altHost = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`;
  const firstImg = f.images.find((i) => i.src && /^https?:/.test(i.src) && !/\.svg(\?|$)/i.test(i.src));
  const [robots, llms, httpRes, altRes, canonRes, ogRes, imgRes] = await Promise.all([
    textOf(`${u.origin}/robots.txt`),
    textOf(`${u.origin}/llms.txt`),
    u.protocol === 'https:' ? status(`http://${u.host}${u.pathname}${u.search}`) : null,
    status(`https://${altHost}/`),
    f.canonical && !sameUrl(f.canonical, page.finalUrl) && normalizeUrl(f.canonical) ? status(f.canonical) : null,
    f.ogImage && normalizeUrl(f.ogImage) ? status(f.ogImage, { redirect: 'follow' }) : null,
    firstImg && normalizeUrl(firstImg.src) ? status(firstImg.src, { redirect: 'follow', headers: { accept: 'image/avif,image/webp,image/*,*/*;q=0.8' } }) : null,
  ]);
  const sm = await sitemapUrls(u.origin, robots);
  const altLoc = altRes?.headers.get('location');
  const ctx = {
    ...page, robots, llms: !!llms,
    sitemapFound: sm.found,
    sitemapListed: sm.found && sm.urls.size ? [...sm.urls].some((x) => sameUrl(x, page.finalUrl) || (f.canonical && sameUrl(x, f.canonical))) : null,
    httpUpgrade: httpRes ? httpRes.status >= 300 && httpRes.status < 400 && /^https:/i.test(httpRes.headers.get('location') || '') : u.protocol === 'https:' ? null : false,
    altHost: !altRes ? { pass: true, detail: `${altHost} not set up` }
      : altRes.status >= 300 && altRes.status < 400 && altLoc && new URL(altLoc, `https://${altHost}/`).hostname === u.hostname ? { pass: true, detail: `${altHost} redirects here` }
      : { pass: false, detail: `${altHost} returns HTTP ${altRes.status}${altLoc ? ` to ${altLoc}` : ''}` },
    canonicalStatus: canonRes?.status ?? null,
    ogImageOk: !!ogRes && ogRes.ok && /^image\//i.test(ogRes.headers.get('content-type') || ''),
    imageType: imgRes?.ok ? (imgRes.headers.get('content-type') || '').split(';')[0] : null,
  };
  const internal = [...new Set(f.links.filter((l) => l.internal).map((l) => l.href))];
  return {
    ...auditPage(f, ctx),
    page: { title: f.title, description: f.description, h1: f.h1[0] || null, canonical: f.canonical, words: f.words, types: f.types, internalLinks: internal.slice(0, 150) },
    jsonld: suggestJsonLd(f, page.finalUrl),
  };
}

async function run(url) {
  const page = await fetchPage(url);
  const result = await audit(page);
  return { url, finalUrl: page.finalUrl || null, status: page.status ?? null, ...result, checkedAt: new Date().toISOString() };
}

// ---------- cache ----------

export const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 500;
// shortcut: per-process (per-isolate on Workers) memory cache; move to the Cache API or KV if hit rate matters.
const cache = new Map();

export async function memo(key, fn, { fresh = false, now = Date.now() } = {}) {
  for (const [k, v] of cache) if (now - v.at > CACHE_TTL_MS) cache.delete(k);
  let entry = cache.get(key);
  if (fresh || !entry) {
    entry = { at: now, result: fn() };
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    const drop = () => cache.get(key) === entry && cache.delete(key);
    entry.result.then((r) => r?.error && drop(), drop);
  }
  return { ...(await entry.result), cached: entry.at !== now };
}

export const auditUrl = (url, { fresh = false, now, runner = run } = {}) => memo(`audit:${url}`, () => runner(url), { fresh, now });
