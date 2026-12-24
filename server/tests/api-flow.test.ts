import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import type {
  ManageEnvelopeResponse,
  PrepareEnvelopeResponse,
  PublishEnvelopeResponse,
  SignEnvelopeViewResponse,
  SubmitSignatureResponse,
} from '@hand-sign/shared';
import { initDb } from '../src/db.js';
import { decryptToken, ensureSessionKey, ensureSigningCertificate } from '../src/crypto.js';
import { createApp } from '../src/app.js';
import { getActiveEnvelopeLockCount } from '../src/services/envelope-service.js';

const MINIMAL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_DATA_URL = `data:image/png;base64,${MINIMAL_PNG.toString('base64')}`;

async function makePdf(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    doc.addPage([595.28, 841.89]);
  }
  return Buffer.from(await doc.save());
}

/** 从 Set-Cookie 提取简单 Cookie 请求头 */
function extractCookieHeader(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  if (raw.length === 0) {
    const single = res.headers.get('set-cookie');
    if (!single) return '';
    return single.split(';')[0];
  }
  return raw.map((c) => c.split(';')[0]).join('; ');
}

function createTestHarness(options?: { adminPasscode?: string }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-api-'));
  const db = initDb(tmpDir);
  const sessionKey = ensureSessionKey(tmpDir);
  const { p12Buffer, passphrase } = ensureSigningCertificate(tmpDir);
  const app = createApp({
    config: {
      port: 3000,
      publicBaseUrl: 'https://sign.example.com',
      adminPasscode: options?.adminPasscode ?? 'secret-admin',
      dataDir: tmpDir,
      maxFileSizeMb: 20,
      maxTotalUploadMb: 60,
      maxPages: 50,
      defaultExpireDays: 7,
      cjkFontPath: '',
    },
    db,
    sessionKey,
    p12Buffer,
    p12Passphrase: passphrase,
  });
  return {
    tmpDir,
    db,
    sessionKey,
    app,
    cleanup() {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

describe('full API lifecycle & security gates', () => {
  it('ADMIN_PASSCODE 保护、429 限流、上传校验与完整双签并发防重流程', async () => {
    const h = createTestHarness({ adminPasscode: 'secret-admin' });
    try {
      // 1. 未认证调 prepare -> 401
      const pdfBytes = await makePdf(2);
      const fdUnauth = new FormData();
      fdUnauth.append('files', new Blob([pdfBytes], { type: 'application/pdf' }), 'lease.pdf');
      const unauthRes = await h.app.request('/api/envelopes/prepare', {
        method: 'POST',
        body: fdUnauth,
      });
      assert.equal(unauthRes.status, 401);

      // 2. 连续 10 次错误发起口令触发 429 限流
      for (let i = 0; i < 10; i++) {
        const badRes = await h.app.request('/api/admin/verify', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
          body: JSON.stringify({ passcode: 'wrong' }),
        });
        assert.equal(badRes.status, 401);
      }
      const blockedRes = await h.app.request('/api/admin/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' },
        body: JSON.stringify({ passcode: 'secret-admin' }),
      });
      assert.equal(blockedRes.status, 429);

      // 3. 另一 IP 用正确口令解锁
      const loginRes = await h.app.request('/api/admin/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.42' },
        body: JSON.stringify({ passcode: 'secret-admin' }),
      });
      assert.equal(loginRes.status, 200);
      const adminCookie = extractCookieHeader(loginRes);
      assert.ok(adminCookie.includes('hs_admin='));

      // 4. 上传加密 PDF -> 400 中文指引
      const encDoc = await PDFDocument.load(pdfBytes);
      encDoc.context.trailerInfo.Encrypt = encDoc.context.register(
        encDoc.context.obj({ Filter: PDFName.of('Standard') }),
      );
      const encBytes = Buffer.from(await encDoc.save({ useObjectStreams: false }));
      const fdEnc = new FormData();
      fdEnc.append('files', new Blob([encBytes], { type: 'application/pdf' }), 'enc.pdf');
      const encRes = await h.app.request('/api/envelopes/prepare', {
        method: 'POST',
        headers: { cookie: adminCookie },
        body: fdEnc,
      });
      assert.equal(encRes.status, 400);
      const encErr = (await encRes.json()) as { error: string };
      assert.ok(encErr.error.includes('密码或权限保护'));

      // 5. 正常上传 2 页 PDF 并读取预览
      const fd = new FormData();
      fd.append('files', new Blob([pdfBytes], { type: 'application/pdf' }), '阳光花园租房合同.pdf');
      const prepRes = await h.app.request('/api/envelopes/prepare', {
        method: 'POST',
        headers: { cookie: adminCookie, 'cf-connecting-ip': '203.0.113.42' },
        body: fd,
      });
      assert.equal(prepRes.status, 200);
      const prep = (await prepRes.json()) as PrepareEnvelopeResponse;
      assert.equal(prep.pageCount, 2);

      const previewRes = await h.app.request(`/api/envelopes/${prep.id}/original.pdf`, {
        headers: { cookie: adminCookie },
      });
      assert.equal(previewRes.status, 200);
      assert.equal(previewRes.headers.get('cache-control'), 'private, no-store');

      // 6. 发布合同（设置 4 位房东口令 5821）
      const pubRes = await h.app.request(`/api/envelopes/${prep.id}/publish`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: adminCookie,
          'cf-connecting-ip': '203.0.113.42',
          'user-agent': 'Chrome/130 Macintosh',
        },
        body: JSON.stringify({
          title: '阳光花园租房合同',
          initiatorName: '乙方（租客）',
          counterpartyName: '甲方（房东）',
          counterpartyPasscode: '5821',
          expireDays: 7,
          fields: [
            {
              role: 'initiator',
              pageIndex: 1,
              xRatio: 0.12,
              yRatio: 0.72,
              widthRatio: 0.28,
              heightRatio: 0.08,
              includeDate: true,
            },
            {
              role: 'counterparty',
              pageIndex: 1,
              xRatio: 0.58,
              yRatio: 0.72,
              widthRatio: 0.28,
              heightRatio: 0.08,
              includeDate: true,
            },
          ],
          signatureDataUrl: PNG_DATA_URL,
        }),
      });
      assert.equal(pubRes.status, 200);
      const pub = (await pubRes.json()) as PublishEnvelopeResponse;
      assert.ok(pub.signUrl.startsWith('https://sign.example.com/sign/'));
      assert.ok(pub.adminUrl.startsWith('https://sign.example.com/manage/'));
      // 3A：shareText 绝不含明文口令
      assert.ok(!pub.shareText.includes('5821'));
      assert.ok(pub.shareText.includes('口令将单独发给您'));

      // 检查数据库存储符合 1A / 安全约束
      const dbRow = h.db
        .prepare('SELECT admin_token_hash, sign_token_encrypted, passcode_hash FROM envelopes WHERE id = ?')
        .get(prep.id) as {
          admin_token_hash: string;
          sign_token_encrypted: string;
          passcode_hash: string;
        };
      assert.notEqual(dbRow.admin_token_hash, pub.adminToken);
      assert.ok(dbRow.passcode_hash.startsWith('scrypt$'));
      assert.equal(decryptToken(dbRow.sign_token_encrypted, h.sessionKey), pub.signToken);

      // 7. 管理页待签状态可解密返回原 signUrl 与无明文口令 shareText
      const manageRes = await h.app.request(`/api/manage/${pub.adminToken}`);
      assert.equal(manageRes.status, 200);
      const manage = (await manageRes.json()) as ManageEnvelopeResponse;
      assert.equal(manage.status, 'pending_counterparty');
      assert.equal(manage.signUrl, pub.signUrl);
      assert.equal(manage.shareText, pub.shareText);
      // 审计 IP 应记录 Cloudflare Tunnel 的真实 IP
      assert.ok(manage.auditEvents.some((e) => e.ipAddress === '203.0.113.42'));

      // 8. 未解锁绕过检查：GET 基础信息不含 fields/pageCount，子资源全部返回 403
      const lockedViewRes = await h.app.request(`/api/sign/${pub.signToken}`);
      assert.equal(lockedViewRes.status, 200);
      const lockedView = (await lockedViewRes.json()) as SignEnvelopeViewResponse;
      assert.equal(lockedView.requiresPasscode, true);
      assert.equal(lockedView.unlocked, false);
      assert.equal(lockedView.fields, undefined);
      assert.equal(lockedView.pageCount, undefined);

      const lockedDocRes = await h.app.request(`/api/sign/${pub.signToken}/document.pdf`);
      assert.equal(lockedDocRes.status, 403);
      const lockedImgRes = await h.app.request(`/api/sign/${pub.signToken}/fields/fake-id/image`);
      assert.equal(lockedImgRes.status, 403);
      const lockedSubmitRes = await h.app.request(`/api/sign/${pub.signToken}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signatureDataUrl: PNG_DATA_URL }),
      });
      assert.equal(lockedSubmitRes.status, 403);
      const lockedDownloadRes = await h.app.request(`/api/sign/${pub.signToken}/download`);
      assert.equal(lockedDownloadRes.status, 403);

      // 9. 解锁后读取发起方签名图（2A）与待签 PDF
      const unlockRes = await h.app.request(`/api/sign/${pub.signToken}/unlock`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.88' },
        body: JSON.stringify({ passcode: '5821' }),
      });
      assert.equal(unlockRes.status, 200);
      const signCookie = extractCookieHeader(unlockRes);

      const unlockedViewRes = await h.app.request(`/api/sign/${pub.signToken}`, {
        headers: { cookie: signCookie },
      });
      const unlockedView = (await unlockedViewRes.json()) as SignEnvelopeViewResponse;
      assert.equal(unlockedView.unlocked, true);
      assert.equal(unlockedView.pageCount, 2);
      const initField = unlockedView.fields!.find((f) => f.role === 'initiator')!;
      const counterField = unlockedView.fields!.find((f) => f.role === 'counterparty')!;
      assert.ok(initField.imageUrl);
      assert.equal(counterField.imageUrl ?? null, null);

      const imgRes = await h.app.request(initField.imageUrl!, {
        headers: { cookie: signCookie },
      });
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await imgRes.arrayBuffer()), MINIMAL_PNG);

      // 试图读取非 initiator 字段签名图 -> 404
      const wrongImgRes = await h.app.request(
        `/api/sign/${pub.signToken}/fields/${counterField.id}/image`,
        { headers: { cookie: signCookie } },
      );
      assert.equal(wrongImgRes.status, 404);

      const docRes = await h.app.request(`/api/sign/${pub.signToken}/document.pdf`, {
        headers: { cookie: signCookie },
      });
      assert.equal(docRes.status, 200);

      // 10. 并发双击提交竞态测试：恰有 1 次 200，另 1 次 409
      const [subA, subB] = await Promise.all([
        h.app.request(`/api/sign/${pub.signToken}/submit`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: signCookie,
            'cf-connecting-ip': '198.51.100.88',
            'user-agent': 'MicroMessenger/8.0 iPhone',
          },
          body: JSON.stringify({ signatureDataUrl: PNG_DATA_URL }),
        }),
        h.app.request(`/api/sign/${pub.signToken}/submit`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: signCookie,
            'cf-connecting-ip': '198.51.100.88',
            'user-agent': 'MicroMessenger/8.0 iPhone',
          },
          body: JSON.stringify({ signatureDataUrl: PNG_DATA_URL }),
        }),
      ]);
      const statuses = [subA.status, subB.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      assert.equal(getActiveEnvelopeLockCount(), 0);

      const winRes = subA.status === 200 ? subA : subB;
      const submitBody = (await winRes.json()) as SubmitSignatureResponse;
      assert.equal(submitBody.status, 'completed');

      // 11. 双方下载的最终 PDF 字节完全一致且哈希匹配，且管理页终态不再返回 signUrl/shareText
      const dlAdmin = await h.app.request(`/api/manage/${pub.adminToken}/download`);
      const dlSign = await h.app.request(`/api/sign/${pub.signToken}/download`, {
        headers: { cookie: signCookie },
      });
      assert.equal(dlAdmin.status, 200);
      assert.equal(dlSign.status, 200);
      assert.equal(dlAdmin.headers.get('x-content-type-options'), 'nosniff');
      assert.ok((dlAdmin.headers.get('content-disposition') ?? '').startsWith('attachment;'));

      const bufAdmin = Buffer.from(await dlAdmin.arrayBuffer());
      const bufSign = Buffer.from(await dlSign.arrayBuffer());
      assert.deepEqual(bufAdmin, bufSign);
      assert.equal(
        crypto.createHash('sha256').update(bufAdmin).digest('hex'),
        submitBody.signedSha256,
      );

      const finalManage = (await (
        await h.app.request(`/api/manage/${pub.adminToken}`)
      ).json()) as ManageEnvelopeResponse;
      assert.equal(finalManage.status, 'completed');
      assert.equal(finalManage.signUrl, undefined);
      assert.equal(finalManage.shareText, undefined);
      assert.equal(
        finalManage.auditEvents.filter((e) => e.eventType === 'completed').length,
        1,
      );
    } finally {
      h.cleanup();
    }
  });

  it('支持作废待签合同及自动识别过期合同', async () => {
    const h = createTestHarness({ adminPasscode: '' });
    try {
      const pdfBytes = await makePdf(1);
      const createOne = async () => {
        const fd = new FormData();
        fd.append('files', new Blob([pdfBytes], { type: 'application/pdf' }), 't.pdf');
        const prep = (await (
          await h.app.request('/api/envelopes/prepare', { method: 'POST', body: fd })
        ).json()) as PrepareEnvelopeResponse;
        const pub = (await (
          await h.app.request(`/api/envelopes/${prep.id}/publish`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              title: '测试合同',
              initiatorName: '乙方',
              counterpartyName: '甲方',
              expireDays: 7,
              fields: [
                { role: 'initiator', pageIndex: 0, xRatio: 0.1, yRatio: 0.7, widthRatio: 0.25, heightRatio: 0.08, includeDate: true },
                { role: 'counterparty', pageIndex: 0, xRatio: 0.6, yRatio: 0.7, widthRatio: 0.25, heightRatio: 0.08, includeDate: true },
              ],
              signatureDataUrl: PNG_DATA_URL,
            }),
          })
        ).json()) as PublishEnvelopeResponse;
        return { id: prep.id, ...pub };
      };

      // 作废测试
      const env1 = await createOne();
      const voidRes = await h.app.request(`/api/manage/${env1.adminToken}/void`, { method: 'POST' });
      assert.equal(voidRes.status, 200);
      const voidSignView = (await (
        await h.app.request(`/api/sign/${env1.signToken}`)
      ).json()) as SignEnvelopeViewResponse;
      assert.equal(voidSignView.status, 'voided');
      const submitAfterVoid = await h.app.request(`/api/sign/${env1.signToken}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signatureDataUrl: PNG_DATA_URL }),
      });
      assert.equal(submitAfterVoid.status, 409);

      // 过期测试
      const env2 = await createOne();
      h.db
        .prepare('UPDATE envelopes SET expires_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 10_000).toISOString(), env2.id);
      const expView = (await (
        await h.app.request(`/api/sign/${env2.signToken}`)
      ).json()) as SignEnvelopeViewResponse;
      assert.equal(expView.status, 'expired');
      const expSubmit = await h.app.request(`/api/sign/${env2.signToken}/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ signatureDataUrl: PNG_DATA_URL }),
      });
      assert.equal(expSubmit.status, 409);
    } finally {
      h.cleanup();
    }
  });

  it('bodyLimit 拦截超过 64KB 的 /api/admin/verify 请求并返回 413', async () => {
    const h = createTestHarness({ adminPasscode: 'secret-admin' });
    try {
      const hugeBody = JSON.stringify({ passcode: 'a'.repeat(70 * 1024) });
      const res = await h.app.request('/api/admin/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: hugeBody,
      });
      assert.equal(res.status, 413);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'PAYLOAD_TOO_LARGE');
    } finally {
      h.cleanup();
    }
  });
});
