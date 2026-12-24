import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { SlidingWindowRateLimiter } from './rate-limit.js';
import { createAdminRoutes } from './routes/admin.js';
import { createEnvelopeRoutes } from './routes/envelopes.js';
import { createManageRoutes } from './routes/manage.js';
import { createSignRoutes } from './routes/sign.js';
import { AppError, type ServiceDeps } from './services/envelope-service.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export interface CreateAppOptions extends ServiceDeps {
  /** 生产模式前端静态产物目录（如 client/dist） */
  staticDir?: string;
}

/** 装配 Hono 应用、全局错误处理、API 路由与单端口静态托管 */
export function createApp(options: CreateAppOptions): Hono {
  const app = new Hono();
  const limiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);

  // 基础安全响应头
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    c.header('X-Frame-Options', 'DENY');
  });

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: err.message, code: err.code }, err.status as 400);
    }
    console.error('[hand_sign] 未处理的服务端错误:', err instanceof Error ? err.message : 'unknown');
    return c.json({ error: '服务器内部错误，请稍后重试', code: 'INTERNAL_ERROR' }, 500);
  });

  const payloadTooLarge = (c: { json: (body: unknown, status: 413) => Response }) =>
    c.json({ error: '请求体大小超出限制', code: 'PAYLOAD_TOO_LARGE' }, 413);

  // HTTP 级请求体大小限制，防止解析前耗尽内存
  app.use(
    '/api/envelopes/prepare',
    bodyLimit({
      maxSize: (options.config.maxTotalUploadMb + 2) * 1024 * 1024,
      onError: payloadTooLarge,
    }),
  );
  app.use(
    '/api/envelopes/:id/publish',
    bodyLimit({ maxSize: 4 * 1024 * 1024, onError: payloadTooLarge }),
  );
  app.use(
    '/api/sign/:signToken/submit',
    bodyLimit({ maxSize: 4 * 1024 * 1024, onError: payloadTooLarge }),
  );
  app.use(
    '/api/admin/verify',
    bodyLimit({ maxSize: 64 * 1024, onError: payloadTooLarge }),
  );
  app.use(
    '/api/sign/:signToken/unlock',
    bodyLimit({ maxSize: 64 * 1024, onError: payloadTooLarge }),
  );

  // 挂载 API 路由
  app.route('/api', createAdminRoutes(options, limiter));
  app.route('/api', createEnvelopeRoutes(options));
  app.route('/api', createManageRoutes(options));
  app.route('/api', createSignRoutes(options, limiter));

  app.all('/api/*', (c) => c.json({ error: '接口不存在', code: 'API_NOT_FOUND' }, 404));

  // 生产模式静态资源托管与 SPA 路由回退
  if (options.staticDir && fs.existsSync(options.staticDir)) {
    const resolvedRoot = path.resolve(options.staticDir);
    const indexHtmlPath = path.join(resolvedRoot, 'index.html');

    app.get('*', (c) => {
      const reqPath = decodeURIComponent(c.req.path);
      const safeRel = reqPath.replace(/^\/+/, '');
      if (safeRel) {
        const candidate = path.resolve(resolvedRoot, safeRel);
        if (
          candidate.startsWith(resolvedRoot + path.sep) &&
          fs.existsSync(candidate) &&
          fs.statSync(candidate).isFile()
        ) {
          const ext = path.extname(candidate).toLowerCase();
          const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
          const cacheHeader = reqPath.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache';
          const content = fs.readFileSync(candidate);
          return new Response(new Uint8Array(content), {
            status: 200,
            headers: {
              'Content-Type': mime,
              'Cache-Control': cacheHeader,
            },
          });
        }
      }

      if (fs.existsSync(indexHtmlPath)) {
        const html = fs.readFileSync(indexHtmlPath);
        return new Response(new Uint8Array(html), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache',
          },
        });
      }
      return c.text('Frontend build not found', 404);
    });
  }

  return app;
}
