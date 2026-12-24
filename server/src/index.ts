import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { ensureSessionKey, ensureSigningCertificate } from './crypto.js';
import { cleanupExpiredDrafts, initDb } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const config = loadConfig();
const db = initDb(config.dataDir);
const sessionKey = ensureSessionKey(config.dataDir);
const { p12Buffer, passphrase } = ensureSigningCertificate(config.dataDir);

// 启动时清理过期草稿，并每小时执行一次
const initialCleaned = cleanupExpiredDrafts(db, config.dataDir);
if (initialCleaned > 0) {
  console.log(`[hand_sign] 启动清理了 ${initialCleaned} 份过期草稿`);
}
const cleanupTimer = setInterval(() => {
  try {
    const count = cleanupExpiredDrafts(db, config.dataDir);
    if (count > 0) {
      console.log(`[hand_sign] 定时清理了 ${count} 份过期草稿`);
    }
  } catch (err) {
    console.error('[hand_sign] 清理草稿失败:', err instanceof Error ? err.message : String(err));
  }
}, 60 * 60 * 1000);
cleanupTimer.unref();

// 自动定位前端生产构建产物目录（兼容 dist/index.js 与 tsx src/index.ts）
const staticCandidates = [
  path.resolve(__dirname, '../../client/dist'),
  path.resolve(process.cwd(), 'client/dist'),
];
const staticDir = staticCandidates.find((p) => fs.existsSync(path.join(p, 'index.html')));

const app = createApp({
  config,
  db,
  sessionKey,
  p12Buffer,
  p12Passphrase: passphrase,
  staticDir,
});

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
  },
  (info) => {
    console.log(
      `[hand_sign] 服务已启动: http://localhost:${info.port} | 发起口令保护: ${config.adminPasscode ? '已开启' : '未开启'} | 静态托管: ${staticDir ? '已启用' : '仅 API'}`,
    );
  },
);

const shutdown = () => {
  clearInterval(cleanupTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
