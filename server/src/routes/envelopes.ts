import { Hono } from 'hono';
import type { PublishEnvelopeRequest } from '@hand-sign/shared';
import { getRequestClientIp, resolvePublicBaseUrl } from '../http-utils.js';
import {
  AppError,
  getDraftOriginalPdf,
  prepareEnvelope,
  publishEnvelope,
  type ServiceDeps,
} from '../services/envelope-service.js';
import { isAdminAuthenticated } from './admin.js';

export function createEnvelopeRoutes(deps: ServiceDeps): Hono {
  const app = new Hono();

  const requireAdmin = (c: Parameters<typeof isAdminAuthenticated>[0]) => {
    if (!isAdminAuthenticated(c, deps)) {
      throw new AppError('请先输入发起口令后再操作', 'ADMIN_AUTH_REQUIRED', 401);
    }
  };

  app.post('/envelopes/prepare', async (c) => {
    requireAdmin(c);
    const formData = await c.req.formData();
    const entries = formData.getAll('files');
    const files: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const entry of entries) {
      if (entry instanceof File) {
        const arrayBuf = await entry.arrayBuffer();
        files.push({ name: entry.name || 'file', bytes: new Uint8Array(arrayBuf) });
      }
    }

    const res = await prepareEnvelope(deps, files, {
      ip: getRequestClientIp(c),
      userAgent: c.req.header('user-agent'),
      publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
    });
    return c.json(res);
  });

  app.get('/envelopes/:id/original.pdf', (c) => {
    requireAdmin(c);
    const { bytes } = getDraftOriginalPdf(deps, c.req.param('id'));
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  app.post('/envelopes/:id/publish', async (c) => {
    requireAdmin(c);
    let body: PublishEnvelopeRequest;
    try {
      body = (await c.req.json()) as PublishEnvelopeRequest;
    } catch {
      throw new AppError('请求数据格式无效', 'INVALID_JSON', 400);
    }

    const res = publishEnvelope(deps, c.req.param('id'), body, {
      ip: getRequestClientIp(c),
      userAgent: c.req.header('user-agent'),
      publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
    });
    return c.json(res);
  });

  return app;
}
