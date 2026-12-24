import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppConfig } from '@hand-sign/shared';
import { safeEqualString, signCookieValue, verifyCookieValue } from '../crypto.js';
import { getRequestClientIp } from '../http-utils.js';
import type { SlidingWindowRateLimiter } from '../rate-limit.js';
import type { ServiceDeps } from '../services/envelope-service.js';

export const ADMIN_COOKIE_NAME = 'hs_admin';
const ADMIN_COOKIE_TTL_SEC = 24 * 60 * 60;

export function isHttpsRequest(c: Context, publicBaseUrl: string): boolean {
  if (publicBaseUrl.startsWith('https://')) return true;
  return c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() === 'https';
}

export function isAdminAuthenticated(c: Context, deps: ServiceDeps): boolean {
  if (!deps.config.adminPasscode) return true;
  const raw = getCookie(c, ADMIN_COOKIE_NAME);
  const payload = verifyCookieValue(raw, deps.sessionKey);
  if (!payload) return false;
  const parts = payload.split(':');
  if (parts.length !== 2 || parts[0] !== 'admin') return false;
  const exp = Number.parseInt(parts[1], 10);
  return Number.isFinite(exp) && exp > Date.now();
}

export function createAdminRoutes(deps: ServiceDeps, limiter: SlidingWindowRateLimiter): Hono {
  const app = new Hono();

  app.get('/config', (c) => {
    const config: AppConfig = {
      adminPasscodeRequired: Boolean(deps.config.adminPasscode),
      adminAuthenticated: isAdminAuthenticated(c, deps),
      maxFileSizeMb: deps.config.maxFileSizeMb,
      maxTotalUploadMb: deps.config.maxTotalUploadMb,
      maxPages: deps.config.maxPages,
      defaultExpireDays: deps.config.defaultExpireDays,
    };
    return c.json(config);
  });

  app.post('/admin/verify', async (c) => {
    if (!deps.config.adminPasscode) {
      return c.json({ ok: true });
    }
    const ip = getRequestClientIp(c);
    const rateKey = `admin:${ip}`;
    if (limiter.isBlocked(rateKey)) {
      return c.json(
        { error: '口令尝试次数过多，请 15 分钟后再试', code: 'RATE_LIMITED' },
        429,
      );
    }

    let body: { passcode?: string };
    try {
      body = (await c.req.json()) as { passcode?: string };
    } catch {
      return c.json({ error: '请求格式无效', code: 'INVALID_JSON' }, 400);
    }

    const passcode = String(body.passcode ?? '').trim();
    if (!safeEqualString(passcode, deps.config.adminPasscode)) {
      limiter.recordFailure(rateKey);
      return c.json({ error: '发起口令不正确，请重试', code: 'INVALID_ADMIN_PASSCODE' }, 401);
    }

    limiter.reset(rateKey);
    const expiresAtMs = Date.now() + ADMIN_COOKIE_TTL_SEC * 1000;
    const cookieVal = signCookieValue(`admin:${expiresAtMs}`, deps.sessionKey);
    setCookie(c, ADMIN_COOKIE_NAME, cookieVal, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttpsRequest(c, deps.config.publicBaseUrl),
      path: '/',
      maxAge: ADMIN_COOKIE_TTL_SEC,
    });
    return c.json({ ok: true });
  });

  return app;
}
