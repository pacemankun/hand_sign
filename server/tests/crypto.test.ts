import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import forge from 'node-forge';
import {
  decryptToken,
  encryptToken,
  ensureSessionKey,
  ensureSigningCertificate,
  generateToken,
  hashPasscode,
  safeEqualString,
  sha256Hex,
  signCookieValue,
  verifyCookieValue,
  verifyPasscode,
} from '../src/crypto.js';
import { SlidingWindowRateLimiter } from '../src/rate-limit.js';
import {
  buildShareText,
  encodeContentDisposition,
  extractClientIp,
  formatShanghaiDate,
  resolvePublicBaseUrl,
  summarizeUserAgent,
} from '../src/http-utils.js';
import { cleanupExpiredDrafts, initDb } from '../src/db.js';
import { loadConfig } from '../src/config.js';

describe('crypto & security helpers', () => {
  it('generateToken 生成高熵不重复 base64url 令牌', () => {
    const a = generateToken();
    const b = generateToken();
    assert.ok(a.length >= 43);
    assert.match(a, /^[A-Za-z0-9_-]+$/);
    assert.notEqual(a, b);
    assert.equal(sha256Hex(a).length, 64);
  });

  it('hashPasscode / verifyPasscode 正确校验口令且使用随机盐', () => {
    const h1 = hashPasscode('1234');
    const h2 = hashPasscode('1234');
    assert.notEqual(h1, h2);
    assert.equal(verifyPasscode('1234', h1), true);
    assert.equal(verifyPasscode('9999', h1), false);
    assert.equal(verifyPasscode('1234', 'invalid'), false);
    assert.equal(safeEqualString('abc', 'abc'), true);
    assert.equal(safeEqualString('abc', 'abcd'), false);
  });

  it('encryptToken / decryptToken 支持 AES-256-GCM 往返并检测篡改', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-key-'));
    try {
      const key = ensureSessionKey(tmpDir);
      assert.equal(key.length, 32);
      // 二次调用复用同一密钥
      assert.deepEqual(ensureSessionKey(tmpDir), key);

      const plain = generateToken();
      const encrypted = encryptToken(plain, key);
      assert.notEqual(encrypted, plain);
      assert.equal(decryptToken(encrypted, key), plain);

      // 篡改密文真实字节应抛错（避免只改动 base64url 末尾忽略填充位）
      const parts = encrypted.split(':');
      assert.equal(parts.length, 3);
      const rawCipher = Buffer.from(parts[2], 'base64url');
      rawCipher[0] ^= 0xff;
      const tampered = `${parts[0]}:${parts[1]}:${rawCipher.toString('base64url')}`;
      assert.throws(() => decryptToken(tampered, key));

      // 错误密钥解密应抛错
      const otherKey = Buffer.alloc(32, 7);
      assert.throws(() => decryptToken(encrypted, otherKey));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('signCookieValue / verifyCookieValue 验签并拒绝伪造值', () => {
    const key = Buffer.alloc(32, 9);
    const cookie = signCookieValue('admin:123456', key);
    assert.equal(verifyCookieValue(cookie, key), 'admin:123456');
    assert.equal(verifyCookieValue(`${cookie}x`, key), null);
    assert.equal(verifyCookieValue('broken', key), null);
    assert.equal(verifyCookieValue(cookie, Buffer.alloc(32, 1)), null);
  });

  it('ensureSigningCertificate 首次生成 RSA-2048 自签名 PKCS#12 并以 0600 权限落盘复用', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-cert-'));
    try {
      const first = ensureSigningCertificate(tmpDir);
      assert.ok(first.p12Buffer.length > 500);
      assert.ok(first.passphrase.length >= 24);

      const passPath = path.join(tmpDir, 'certs', 'signing.pass');
      const mode = fs.statSync(passPath).mode & 0o777;
      assert.equal(mode, 0o600);

      // 使用 node-forge 解析生成出的 P12 验证结构完整
      const asn1 = forge.asn1.fromDer(first.p12Buffer.toString('binary'));
      const p12 = forge.pkcs12.pkcs12FromAsn1(asn1, first.passphrase);
      const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag];
      assert.ok(certBags && certBags.length >= 1);
      const cn = certBags[0].cert?.subject.getField('CN')?.value;
      assert.equal(cn, 'HandSign Self-Hosted Signer');

      // 二次调用复用同一文件
      const second = ensureSigningCertificate(tmpDir);
      assert.deepEqual(second.p12Buffer, first.p12Buffer);
      assert.equal(second.passphrase, first.passphrase);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('SlidingWindowRateLimiter', () => {
  it('15 分钟窗口内第 10 次失败后触发限流，reset 后解除', () => {
    const limiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
    for (let i = 0; i < 9; i++) {
      limiter.recordFailure('ip-1');
      assert.equal(limiter.isBlocked('ip-1'), false);
    }
    limiter.recordFailure('ip-1');
    assert.equal(limiter.isBlocked('ip-1'), true);
    assert.equal(limiter.isBlocked('ip-2'), false);
    limiter.reset('ip-1');
    assert.equal(limiter.isBlocked('ip-1'), false);
  });
});

describe('http-utils & config', () => {
  it('extractClientIp 优先 CF-Connecting-IP -> X-Forwarded-For 第一项 -> remoteAddress', () => {
    const h1 = new Headers({
      'cf-connecting-ip': '203.0.113.10',
      'x-forwarded-for': '198.51.100.2, 10.0.0.1',
    });
    assert.equal(extractClientIp(h1, '127.0.0.1'), '203.0.113.10');

    const h2 = new Headers({
      'x-forwarded-for': ' 198.51.100.2 , 10.0.0.1 ',
    });
    assert.equal(extractClientIp(h2, '127.0.0.1'), '198.51.100.2');

    assert.equal(extractClientIp(new Headers(), '127.0.0.1'), '127.0.0.1');
  });

  it('resolvePublicBaseUrl 优先使用配置的 PUBLIC_BASE_URL', () => {
    assert.equal(
      resolvePublicBaseUrl(new Headers({ host: 'localhost:3000' }), 'https://sign.example.com/'),
      'https://sign.example.com',
    );
    assert.equal(
      resolvePublicBaseUrl(new Headers({ host: 'sign.demo.com', 'x-forwarded-proto': 'https' })),
      'https://sign.demo.com',
    );
  });

  it('buildShareText 在有口令时提示单独发送且不含明文口令', () => {
    const withPass = buildShareText({
      title: '通用合作协议',
      signUrl: 'https://sign.example.com/sign/abc',
      hasPasscode: true,
      counterpartyName: '乙方',
    });
    assert.ok(withPass.includes('https://sign.example.com/sign/abc'));
    assert.ok(withPass.includes('口令将单独发给您'));

    const withoutPass = buildShareText({
      title: '通用合作协议',
      signUrl: 'https://sign.example.com/sign/abc',
      hasPasscode: false,
      counterpartyName: '乙方',
    });
    assert.ok(!withoutPass.includes('口令将单独发给您'));
  });

  it('encodeContentDisposition、summarizeUserAgent、formatShanghaiDate 输出规范', () => {
    assert.ok(encodeContentDisposition('合作协议.pdf').includes("filename*=UTF-8''"));
    assert.ok(summarizeUserAgent('Mozilla/5.0 MicroMessenger/8.0 iPhone').includes('微信'));
    // UTC 2026-12-24 20:00:00 在东八区是 2026-12-25
    assert.equal(formatShanghaiDate('2026-12-24T20:00:00.000Z'), '2026-12-25');
  });

  it('loadConfig 读取默认限制参数', () => {
    const cfg = loadConfig({ PORT: '4567', MAX_FILE_SIZE_MB: '15' } as NodeJS.ProcessEnv);
    assert.equal(cfg.port, 4567);
    assert.equal(cfg.maxFileSizeMb, 15);
    assert.equal(cfg.maxTotalUploadMb, 60);
    assert.equal(cfg.maxPages, 50);
    assert.equal(cfg.defaultExpireDays, 7);
  });

  it('loadConfig 在子目录 cwd 下仍能读取仓库根目录 .env 并锚定相对 DATA_DIR', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-repo-root-'));
    const subCwd = path.join(repoRoot, 'server');
    fs.mkdirSync(subCwd, { recursive: true });
    fs.writeFileSync(
      path.join(repoRoot, '.env'),
      'ADMIN_PASSCODE=root-secret\nDATA_DIR=./data\n',
      'utf8',
    );
    try {
      const cfg = loadConfig(undefined, { cwd: subCwd, repoRoot });
      assert.equal(cfg.adminPasscode, 'root-secret');
      assert.equal(cfg.dataDir, path.join(repoRoot, 'data'));
    } finally {
      delete process.env.ADMIN_PASSCODE;
      delete process.env.DATA_DIR;
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});

describe('db & cleanupExpiredDrafts', () => {
  it('仅清理超过 24h 的 draft 记录及其目录，保留其他状态合同', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-db-'));
    try {
      const db = initDb(tmpDir);
      const oldIso = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      const freshIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

      for (const id of ['old-draft', 'fresh-draft', 'pending-env']) {
        fs.mkdirSync(path.join(tmpDir, 'envelopes', id), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'envelopes', id, 'original.pdf'), 'pdf');
      }

      const insert = db.prepare(`
        INSERT INTO envelopes (
          id, title, status, initiator_name, counterparty_name,
          original_filename, original_pdf_path, original_sha256, page_count, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run('old-draft', '旧草稿', 'draft', '乙方', '甲方', 'a.pdf', 'envelopes/old-draft/original.pdf', 'h1', 1, oldIso);
      insert.run('fresh-draft', '新草稿', 'draft', '乙方', '甲方', 'b.pdf', 'envelopes/fresh-draft/original.pdf', 'h2', 1, freshIso);
      insert.run('pending-env', '待签合同', 'pending_counterparty', '乙方', '甲方', 'c.pdf', 'envelopes/pending-env/original.pdf', 'h3', 1, oldIso);

      const removed = cleanupExpiredDrafts(db, tmpDir);
      assert.equal(removed, 1);
      assert.equal(fs.existsSync(path.join(tmpDir, 'envelopes', 'old-draft')), false);
      assert.equal(fs.existsSync(path.join(tmpDir, 'envelopes', 'fresh-draft')), true);
      assert.equal(fs.existsSync(path.join(tmpDir, 'envelopes', 'pending-env')), true);

      const rows = db.prepare('SELECT id FROM envelopes ORDER BY id').all() as Array<{ id: string }>;
      assert.deepEqual(rows.map((r) => r.id), ['fresh-draft', 'pending-env']);
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
