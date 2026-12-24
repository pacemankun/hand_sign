import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { sha256Hex, signCookieValue, verifyCookieValue } from '../crypto.js';
import {
  encodeContentDisposition,
  getRequestClientIp,
  resolvePublicBaseUrl,
} from '../http-utils.js';
import type { SlidingWindowRateLimiter } from '../rate-limit.js';
import {
  AppError,
  getInitiatorFieldImage,
  getSignDocumentPdf,
  getSignDownload,
  getSignView,
  submitCounterpartySignature,
  verifySignPasscode,
  type ServiceDeps,
} from '../services/envelope-service.js';
import { isHttpsRequest } from './admin.js';

const SIGN_COOKIE_TTL_SEC = 4 * 60 * 60;

function signCookieName(signToken: string): string {
  return `hs_s_${sha256Hex(signToken).slice(0, 12)}`;
}

function isSignUnlocked(c: Context, signToken: string, deps: ServiceDeps): boolean {
  const tokenHash = sha256Hex(signToken);
  const raw = getCookie(c, signCookieName(signToken));
  const payload = verifyCookieValue(raw, deps.sessionKey);
  if (!payload) return false;
  const parts = payload.split(':');
  if (parts.length !== 3 || parts[0] !== 'sign' || parts[1] !== tokenHash) return false;
  const exp = Number.parseInt(parts[2], 10);
  return Number.isFinite(exp) && exp > Date.now();
}

export function createSignRoutes(deps: ServiceDeps, limiter: SlidingWindowRateLimiter): Hono {
  const app = new Hono();

  app.get('/sign/:signToken', (c) => {
    const signToken = c.req.param('signToken');
    const unlocked = isSignUnlocked(c, signToken, deps);
    const shouldLogView = c.req.query('poll') !== '1';
    const res = getSignView(
      deps,
      signToken,
      unlocked,
      {
        ip: getRequestClientIp(c),
        userAgent: c.req.header('user-agent'),
        publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
      },
      shouldLogView,
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json(res);
  });

  app.post('/sign/:signToken/unlock', async (c) => {
    const signToken = c.req.param('signToken');
    const ip = getRequestClientIp(c);
    const rateKey = `sign:${sha256Hex(signToken).slice(0, 12)}:${ip}`;
    if (limiter.isBlocked(rateKey)) {
      return c.json(
        { error: '口令错误次数过多，请 15 分钟后再试', code: 'RATE_LIMITED' },
        429,
      );
    }

    let body: { passcode?: string };
    try {
      body = (await c.req.json()) as { passcode?: string };
    } catch {
      throw new AppError('请求数据格式无效', 'INVALID_JSON', 400);
    }

    const result = verifySignPasscode(deps, signToken, body.passcode ?? '', {
      ip,
      userAgent: c.req.header('user-agent'),
      publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
    });

    if (!result.ok) {
      limiter.recordFailure(rateKey);
      return c.json({ error: '查看口令不正确，请核对后重试', code: 'INVALID_PASSCODE' }, 401);
    }

    limiter.reset(rateKey);
    const tokenHash = sha256Hex(signToken);
    const expMs = Date.now() + SIGN_COOKIE_TTL_SEC * 1000;
    const cookieVal = signCookieValue(`sign:${tokenHash}:${expMs}`, deps.sessionKey);
    setCookie(c, signCookieName(signToken), cookieVal, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: isHttpsRequest(c, deps.config.publicBaseUrl),
      path: '/',
      maxAge: SIGN_COOKIE_TTL_SEC,
    });
    return c.json({ ok: true });
  });

  app.get('/sign/:signToken/document.pdf', (c) => {
    const signToken = c.req.param('signToken');
    const bytes = getSignDocumentPdf(deps, signToken, isSignUnlocked(c, signToken, deps));
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.get('/sign/:signToken/fields/:fieldId/image', (c) => {
    const signToken = c.req.param('signToken');
    const bytes = getInitiatorFieldImage(
      deps,
      signToken,
      c.req.param('fieldId'),
      isSignUnlocked(c, signToken, deps),
    );
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.post('/sign/:signToken/submit', async (c) => {
    const signToken = c.req.param('signToken');
    let body: { signatureDataUrl?: string };
    try {
      body = (await c.req.json()) as { signatureDataUrl?: string };
    } catch {
      throw new AppError('请求数据格式无效', 'INVALID_JSON', 400);
    }

    const res = await submitCounterpartySignature(
      deps,
      signToken,
      isSignUnlocked(c, signToken, deps),
      body.signatureDataUrl ?? '',
      {
        ip: getRequestClientIp(c),
        userAgent: c.req.header('user-agent'),
        publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
      },
    );
    return c.json(res);
  });

  app.get('/sign/:signToken/download', (c) => {
    const signToken = c.req.param('signToken');
    const { bytes, filename } = getSignDownload(
      deps,
      signToken,
      isSignUnlocked(c, signToken, deps),
    );
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': encodeContentDisposition(filename),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  });

  return app;
}
