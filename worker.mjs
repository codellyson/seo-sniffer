import { DurableObject } from 'cloudflare:workers';
import page from './index.html';
import { handle } from './app.mjs';
import { memoryLimiter } from './ratelimit.mjs';

// One object per client IP, so every lookup from that IP is counted in one place.
export class AuditLimiter extends DurableObject {
  allow = memoryLimiter(120);
  check() {
    return this.allow('ip');
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (env.CANONICAL_HOST && url.hostname !== env.CANONICAL_HOST) {
      url.hostname = env.CANONICAL_HOST;
      return Response.redirect(url, 301);
    }
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    const limit = () => env.LIMITER.get(env.LIMITER.idFromName(ip)).check();
    return handle(request, { page, origin: url.origin, limit, env });
  },
};
