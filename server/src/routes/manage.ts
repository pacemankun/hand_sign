import { Hono } from 'hono';
import {
  encodeContentDisposition,
  getRequestClientIp,
  resolvePublicBaseUrl,
} from '../http-utils.js';
import {
  getManageDownload,
  getManageView,
  voidEnvelope,
  type ServiceDeps,
} from '../services/envelope-service.js';

export function createManageRoutes(deps: ServiceDeps): Hono {
  const app = new Hono();

  app.get('/manage/:adminToken', (c) => {
    const res = getManageView(deps, c.req.param('adminToken'), {
      ip: getRequestClientIp(c),
      userAgent: c.req.header('user-agent'),
      publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json(res);
  });

  app.post('/manage/:adminToken/void', (c) => {
    const res = voidEnvelope(deps, c.req.param('adminToken'), {
      ip: getRequestClientIp(c),
      userAgent: c.req.header('user-agent'),
      publicBaseUrl: resolvePublicBaseUrl(c.req.raw.headers, deps.config.publicBaseUrl),
    });
    return c.json(res);
  });

  app.get('/manage/:adminToken/download', (c) => {
    const { bytes, filename } = getManageDownload(deps, c.req.param('adminToken'));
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
