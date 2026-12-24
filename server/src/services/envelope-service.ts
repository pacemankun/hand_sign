import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_COUNTERPARTY_NAME,
  DEFAULT_INITIATOR_NAME,
  MAX_EXPIRE_DAYS,
  MIN_EXPIRE_DAYS,
  PASSCODE_MAX_LEN,
  PASSCODE_MIN_LEN,
  type AuditEventType,
  type AuditEventView,
  type EnvelopeStatus,
  type ManageEnvelopeResponse,
  type PrepareEnvelopeResponse,
  type PublishEnvelopeRequest,
  type PublishEnvelopeResponse,
  type SignatureFieldInput,
  type SignatureFieldView,
  type SignEnvelopeViewResponse,
  type SignerRole,
  type SubmitSignatureResponse,
} from '@hand-sign/shared';
import type { AppServerConfig } from '../config.js';
import {
  decryptToken,
  encryptToken,
  generateToken,
  hashPasscode,
  sha256Hex,
  verifyPasscode,
} from '../crypto.js';
import { buildShareText } from '../http-utils.js';
import { finalizeSignedPdf } from '../pdf/finalize.js';
import {
  FileValidationError,
  normalizeUploadedFilesToPdf,
  validateSignaturePng,
} from '../pdf/validate.js';

/** 业务错误类型 */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export interface RequestMeta {
  ip: string;
  userAgent: string | undefined;
  publicBaseUrl: string;
}

interface EnvelopeRow {
  id: string;
  title: string;
  status: EnvelopeStatus;
  initiator_name: string;
  counterparty_name: string;
  admin_token_hash: string | null;
  sign_token_hash: string | null;
  sign_token_encrypted: string | null;
  passcode_hash: string | null;
  original_filename: string;
  original_pdf_path: string;
  original_sha256: string;
  signed_pdf_path: string | null;
  signed_sha256: string | null;
  page_count: number;
  expires_at: string | null;
  created_at: string;
  completed_at: string | null;
}

interface FieldRow {
  id: string;
  envelope_id: string;
  role: SignerRole;
  page_index: number;
  x_ratio: number;
  y_ratio: number;
  width_ratio: number;
  height_ratio: number;
  include_date: number;
  signed_at: string | null;
  signature_image_path: string | null;
}

interface AuditRow {
  id: string;
  envelope_id: string;
  event_type: AuditEventType;
  actor_role: SignerRole | 'system';
  ip_address: string | null;
  user_agent: string | null;
  metadata_json: string | null;
  created_at: string;
}

export interface ServiceDeps {
  config: AppServerConfig;
  db: DatabaseSync;
  sessionKey: Buffer;
  p12Buffer: Buffer;
  p12Passphrase: string;
}

/** 合同级内存互斥锁，避免并发双击同时触发 PDF 合成 */
const envelopeLocks = new Map<string, Promise<unknown>>();

/** 返回当前活跃的互斥锁数量（便于测试验证无内存泄漏） */
export function getActiveEnvelopeLockCount(): number {
  return envelopeLocks.size;
}

async function withEnvelopeLock<T>(envelopeId: string, fn: () => Promise<T>): Promise<T> {
  const prev = envelopeLocks.get(envelopeId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  envelopeLocks.set(envelopeId, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (envelopeLocks.get(envelopeId) === tail) {
      envelopeLocks.delete(envelopeId);
    }
  }
}

function recordAudit(
  db: DatabaseSync,
  envelopeId: string,
  eventType: AuditEventType,
  actorRole: SignerRole | 'system',
  ip: string | null,
  userAgent: string | null,
  metadata?: Record<string, unknown>,
  createdAt: string = new Date().toISOString(),
): void {
  db.prepare(`
    INSERT INTO audit_events (
      id, envelope_id, event_type, actor_role, ip_address, user_agent, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    envelopeId,
    eventType,
    actorRole,
    ip,
    userAgent ? userAgent.slice(0, 300) : null,
    metadata ? JSON.stringify(metadata) : null,
    createdAt,
  );
}

/** 实时检查并落库过期状态 */
function refreshExpirationIfNeeded(db: DatabaseSync, row: EnvelopeRow): EnvelopeRow {
  if (
    row.status === 'pending_counterparty' &&
    row.expires_at &&
    new Date(row.expires_at).getTime() <= Date.now()
  ) {
    const res = db
      .prepare(`UPDATE envelopes SET status = 'expired' WHERE id = ? AND status = 'pending_counterparty'`)
      .run(row.id);
    if (res.changes > 0) {
      recordAudit(db, row.id, 'expired', 'system', null, null);
    }
    return { ...row, status: 'expired' };
  }
  return row;
}

function resolveDataPath(dataDir: string, relativePath: string): string {
  const full = path.resolve(dataDir, relativePath);
  const root = path.resolve(dataDir) + path.sep;
  if (!full.startsWith(root)) {
    throw new AppError('非法文件路径', 'INVALID_PATH', 400);
  }
  return full;
}

function getEnvelopeByAdminToken(db: DatabaseSync, adminToken: string): EnvelopeRow {
  const hash = sha256Hex(adminToken);
  const row = db
    .prepare('SELECT * FROM envelopes WHERE admin_token_hash = ?')
    .get(hash) as EnvelopeRow | undefined;
  if (!row) {
    throw new AppError('未找到对应的合同管理记录', 'NOT_FOUND', 404);
  }
  return refreshExpirationIfNeeded(db, row);
}

function getEnvelopeBySignToken(db: DatabaseSync, signToken: string): EnvelopeRow {
  const hash = sha256Hex(signToken);
  const row = db
    .prepare('SELECT * FROM envelopes WHERE sign_token_hash = ?')
    .get(hash) as EnvelopeRow | undefined;
  if (!row) {
    throw new AppError('签署链接无效或已不存在', 'NOT_FOUND', 404);
  }
  return refreshExpirationIfNeeded(db, row);
}

function validateFields(fields: SignatureFieldInput[], pageCount: number): void {
  if (!Array.isArray(fields) || fields.length < 2) {
    throw new AppError('请至少为双方各放置一个签名位置', 'INVALID_FIELDS', 400);
  }
  let initCount = 0;
  let counterCount = 0;
  for (const f of fields) {
    if (f.role !== 'initiator' && f.role !== 'counterparty') {
      throw new AppError('签名角色无效', 'INVALID_FIELDS', 400);
    }
    if (!Number.isInteger(f.pageIndex) || f.pageIndex < 0 || f.pageIndex >= pageCount) {
      throw new AppError('签名位置页码超出合同页数范围', 'INVALID_FIELDS', 400);
    }
    const nums = [f.xRatio, f.yRatio, f.widthRatio, f.heightRatio];
    if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      throw new AppError('签名位置坐标无效', 'INVALID_FIELDS', 400);
    }
    if (
      f.xRatio < 0 ||
      f.yRatio < 0 ||
      f.widthRatio <= 0.02 ||
      f.heightRatio <= 0.015 ||
      f.xRatio + f.widthRatio > 1.001 ||
      f.yRatio + f.heightRatio > 1.001
    ) {
      throw new AppError('签名框位置或大小超出页面范围', 'INVALID_FIELDS', 400);
    }
    if (f.role === 'initiator') initCount += 1;
    else counterCount += 1;
  }
  if (initCount < 1 || counterCount < 1) {
    throw new AppError('发起方与对方均需至少放置一个签名位置', 'MISSING_SIGNER_FIELD', 400);
  }
}

function mapAuditRow(row: AuditRow): AuditEventView {
  let metadata: Record<string, unknown> | null = null;
  if (row.metadata_json) {
    try {
      metadata = JSON.parse(row.metadata_json) as Record<string, unknown>;
    } catch {
      metadata = null;
    }
  }
  return {
    id: row.id,
    eventType: row.event_type,
    actorRole: row.actor_role,
    ipAddress: row.ip_address,
    userAgent: row.user_agent,
    metadata,
    createdAt: row.created_at,
  };
}

/** 步骤 1：校验并标准化上传的文件，生成草稿 */
export async function prepareEnvelope(
  deps: ServiceDeps,
  files: Array<{ name: string; bytes: Uint8Array }>,
  meta: RequestMeta,
): Promise<PrepareEnvelopeResponse> {
  let normalized;
  try {
    normalized = await normalizeUploadedFilesToPdf(files, {
      maxFileSizeBytes: deps.config.maxFileSizeMb * 1024 * 1024,
      maxTotalBytes: deps.config.maxTotalUploadMb * 1024 * 1024,
      maxPages: deps.config.maxPages,
    });
  } catch (err) {
    if (err instanceof FileValidationError) {
      throw new AppError(err.message, err.code, err.status);
    }
    throw err;
  }

  const id = crypto.randomUUID();
  const relDir = path.join('envelopes', id);
  const relPdfPath = path.join(relDir, 'original.pdf');
  const absDir = resolveDataPath(deps.config.dataDir, relDir);
  fs.mkdirSync(absDir, { recursive: true });
  fs.writeFileSync(path.join(absDir, 'original.pdf'), normalized.pdfBytes);

  const originalSha256 = sha256Hex(normalized.pdfBytes);
  const titleDefault = normalized.displayFilename.replace(/\.pdf$/i, '').slice(0, 80) || '未命名合同';
  const nowIso = new Date().toISOString();

  deps.db
    .prepare(`
      INSERT INTO envelopes (
        id, title, status, initiator_name, counterparty_name,
        original_filename, original_pdf_path, original_sha256,
        page_count, created_at
      ) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      titleDefault,
      DEFAULT_INITIATOR_NAME,
      DEFAULT_COUNTERPARTY_NAME,
      normalized.displayFilename,
      relPdfPath,
      originalSha256,
      normalized.pageCount,
      nowIso,
    );

  recordAudit(deps.db, id, 'created', 'initiator', meta.ip, meta.userAgent ?? null, {
    pageCount: normalized.pageCount,
  });

  return {
    id,
    pageCount: normalized.pageCount,
    originalFilename: normalized.displayFilename,
    originalSha256,
  };
}

/** 读取草稿原始 PDF（供步骤 2 预览） */
export function getDraftOriginalPdf(deps: ServiceDeps, envelopeId: string): {
  bytes: Buffer;
  filename: string;
} {
  const row = deps.db
    .prepare(`SELECT * FROM envelopes WHERE id = ? AND status = 'draft'`)
    .get(envelopeId) as EnvelopeRow | undefined;
  if (!row) {
    throw new AppError('草稿不存在或已发布', 'NOT_FOUND', 404);
  }
  const absPath = resolveDataPath(deps.config.dataDir, row.original_pdf_path);
  return { bytes: fs.readFileSync(absPath), filename: row.original_filename };
}

/** 步骤 3：发起方完成签名并发布合同，生成管理链接与房东专属签署链接 */
export function publishEnvelope(
  deps: ServiceDeps,
  envelopeId: string,
  body: PublishEnvelopeRequest,
  meta: RequestMeta,
): PublishEnvelopeResponse {
  const row = deps.db
    .prepare(`SELECT * FROM envelopes WHERE id = ? AND status = 'draft'`)
    .get(envelopeId) as EnvelopeRow | undefined;
  if (!row) {
    throw new AppError('草稿不存在或已发布，请重新上传合同', 'NOT_FOUND', 404);
  }

  const title = (body.title ?? '').trim().slice(0, 100);
  if (!title) {
    throw new AppError('请填写合同标题', 'INVALID_TITLE', 400);
  }
  const initiatorName = (body.initiatorName ?? DEFAULT_INITIATOR_NAME).trim().slice(0, 40) || DEFAULT_INITIATOR_NAME;
  const counterpartyName = (body.counterpartyName ?? DEFAULT_COUNTERPARTY_NAME).trim().slice(0, 40) || DEFAULT_COUNTERPARTY_NAME;

  const expireDaysRaw = Number(body.expireDays ?? deps.config.defaultExpireDays);
  if (!Number.isInteger(expireDaysRaw) || expireDaysRaw < MIN_EXPIRE_DAYS || expireDaysRaw > MAX_EXPIRE_DAYS) {
    throw new AppError(`有效期需在 ${MIN_EXPIRE_DAYS} 到 ${MAX_EXPIRE_DAYS} 天之间`, 'INVALID_EXPIRE_DAYS', 400);
  }

  const rawPasscode = (body.counterpartyPasscode ?? '').trim();
  let passcodeHash: string | null = null;
  if (rawPasscode.length > 0) {
    if (
      rawPasscode.length < PASSCODE_MIN_LEN ||
      rawPasscode.length > PASSCODE_MAX_LEN ||
      !/^[A-Za-z0-9]+$/.test(rawPasscode)
    ) {
      throw new AppError(
        `查看口令须为 ${PASSCODE_MIN_LEN}~${PASSCODE_MAX_LEN} 位数字或字母`,
        'INVALID_PASSCODE',
        400,
      );
    }
    passcodeHash = hashPasscode(rawPasscode);
  }

  validateFields(body.fields, row.page_count);

  let initiatorPng: Buffer;
  try {
    initiatorPng = validateSignaturePng(body.signatureDataUrl);
  } catch (err) {
    if (err instanceof FileValidationError) {
      throw new AppError(err.message, err.code, err.status);
    }
    throw err;
  }

  const adminToken = generateToken();
  const signToken = generateToken();
  const adminTokenHash = sha256Hex(adminToken);
  const signTokenHash = sha256Hex(signToken);
  const signTokenEncrypted = encryptToken(signToken, deps.sessionKey);

  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + expireDaysRaw * 24 * 60 * 60 * 1000).toISOString();

  const relInitImg = path.join('envelopes', row.id, 'initiator.png');
  const absInitImg = resolveDataPath(deps.config.dataDir, relInitImg);
  fs.mkdirSync(path.dirname(absInitImg), { recursive: true });
  fs.writeFileSync(absInitImg, initiatorPng);

  deps.db.exec('BEGIN IMMEDIATE;');
  try {
    const upd = deps.db
      .prepare(`
        UPDATE envelopes
        SET title = ?, status = 'pending_counterparty',
            initiator_name = ?, counterparty_name = ?,
            admin_token_hash = ?, sign_token_hash = ?, sign_token_encrypted = ?,
            passcode_hash = ?, expires_at = ?
        WHERE id = ? AND status = 'draft'
      `)
      .run(
        title,
        initiatorName,
        counterpartyName,
        adminTokenHash,
        signTokenHash,
        signTokenEncrypted,
        passcodeHash,
        expiresAt,
        row.id,
      );

    if (upd.changes !== 1) {
      throw new AppError('草稿状态已变更，请刷新后重试', 'CONFLICT', 409);
    }

    const insertField = deps.db.prepare(`
      INSERT INTO signature_fields (
        id, envelope_id, role, page_index,
        x_ratio, y_ratio, width_ratio, height_ratio,
        include_date, signed_at, signature_image_path
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const f of body.fields) {
      const clampedW = Math.min(f.widthRatio, 1 - f.xRatio);
      const clampedH = Math.min(f.heightRatio, 1 - f.yRatio);
      insertField.run(
        crypto.randomUUID(),
        row.id,
        f.role,
        f.pageIndex,
        f.xRatio,
        f.yRatio,
        clampedW,
        clampedH,
        f.includeDate ? 1 : 0,
        f.role === 'initiator' ? nowIso : null,
        f.role === 'initiator' ? relInitImg : null,
      );
    }

    recordAudit(
      deps.db,
      row.id,
      'published',
      'initiator',
      meta.ip,
      meta.userAgent ?? null,
      { hasPasscode: Boolean(passcodeHash), expireDays: expireDaysRaw },
      nowIso,
    );
    deps.db.exec('COMMIT;');
  } catch (err) {
    deps.db.exec('ROLLBACK;');
    throw err;
  }

  const adminUrl = `${meta.publicBaseUrl}/manage/${adminToken}`;
  const signUrl = `${meta.publicBaseUrl}/sign/${signToken}`;
  const hasPasscode = Boolean(passcodeHash);
  const shareText = buildShareText({ title, signUrl, hasPasscode, counterpartyName });

  return {
    adminToken,
    signToken,
    adminUrl,
    signUrl,
    expiresAt,
    shareText,
    hasPasscode,
  };
}

/** 获取管理页视图 */
export function getManageView(
  deps: ServiceDeps,
  adminToken: string,
  meta: RequestMeta,
): ManageEnvelopeResponse {
  const row = getEnvelopeByAdminToken(deps.db, adminToken);
  const fields = deps.db
    .prepare('SELECT role FROM signature_fields WHERE envelope_id = ?')
    .all(row.id) as Array<{ role: SignerRole }>;
  const audits = deps.db
    .prepare('SELECT * FROM audit_events WHERE envelope_id = ? ORDER BY created_at ASC')
    .all(row.id) as unknown as AuditRow[];

  const hasPasscode = Boolean(row.passcode_hash);
  const res: ManageEnvelopeResponse = {
    id: row.id,
    title: row.title,
    status: row.status,
    initiatorName: row.initiator_name,
    counterpartyName: row.counterparty_name,
    originalFilename: row.original_filename,
    pageCount: row.page_count,
    originalSha256: row.original_sha256,
    signedSha256: row.signed_sha256,
    hasPasscode,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    fieldsSummary: {
      initiatorCount: fields.filter((f) => f.role === 'initiator').length,
      counterpartyCount: fields.filter((f) => f.role === 'counterparty').length,
    },
    auditEvents: audits.map(mapAuditRow),
  };

  if (row.status === 'pending_counterparty' && row.sign_token_encrypted) {
    const signToken = decryptToken(row.sign_token_encrypted, deps.sessionKey);
    const signUrl = `${meta.publicBaseUrl}/sign/${signToken}`;
    res.signUrl = signUrl;
    res.shareText = buildShareText({
      title: row.title,
      signUrl,
      hasPasscode,
      counterpartyName: row.counterparty_name,
    });
  }

  if (row.status === 'completed') {
    res.downloadUrl = `/api/manage/${encodeURIComponent(adminToken)}/download`;
  }

  return res;
}

/** 发起方作废待签合同 */
export function voidEnvelope(
  deps: ServiceDeps,
  adminToken: string,
  meta: RequestMeta,
): { status: 'voided' } {
  const row = getEnvelopeByAdminToken(deps.db, adminToken);
  if (row.status !== 'pending_counterparty') {
    throw new AppError('当前状态不可作废合同', 'INVALID_STATE', 409);
  }
  const upd = deps.db
    .prepare(`UPDATE envelopes SET status = 'voided' WHERE id = ? AND status = 'pending_counterparty'`)
    .run(row.id);
  if (upd.changes !== 1) {
    throw new AppError('合同状态已变更，无法作废', 'CONFLICT', 409);
  }
  recordAudit(deps.db, row.id, 'voided', 'initiator', meta.ip, meta.userAgent ?? null);
  return { status: 'voided' };
}

/** 下载最终已签名 PDF（管理端） */
export function getManageDownload(deps: ServiceDeps, adminToken: string): {
  bytes: Buffer;
  filename: string;
} {
  const row = getEnvelopeByAdminToken(deps.db, adminToken);
  if (row.status !== 'completed' || !row.signed_pdf_path) {
    throw new AppError('合同尚未签署完成，暂时无法下载', 'NOT_COMPLETED', 409);
  }
  const absPath = resolveDataPath(deps.config.dataDir, row.signed_pdf_path);
  const safeBase = row.title.replace(/[\\/:*?"<>|]/g, '_') || 'signed-contract';
  return { bytes: fs.readFileSync(absPath), filename: `${safeBase}_已签署.pdf` };
}

/** 检查当前请求是否已解锁该签署会话 */
export function assertSignAuthorized(
  row: EnvelopeRow,
  unlocked: boolean,
): void {
  if (row.passcode_hash && !unlocked) {
    throw new AppError('请先输入查看口令解锁后再访问合同', 'PASSCODE_REQUIRED', 403);
  }
}

/** 获取房东签署页视图（未解锁时严禁返回 pageCount/fields） */
export function getSignView(
  deps: ServiceDeps,
  signToken: string,
  unlocked: boolean,
  meta: RequestMeta,
  shouldLogView: boolean,
): SignEnvelopeViewResponse {
  const row = getEnvelopeBySignToken(deps.db, signToken);
  const requiresPasscode = Boolean(row.passcode_hash);
  const effectiveUnlocked = !requiresPasscode || unlocked;

  if (shouldLogView && row.status === 'pending_counterparty') {
    recordAudit(deps.db, row.id, 'viewed', 'counterparty', meta.ip, meta.userAgent ?? null);
  }

  const base: SignEnvelopeViewResponse = {
    title: row.title,
    status: row.status,
    initiatorName: row.initiator_name,
    counterpartyName: row.counterparty_name,
    expiresAt: row.expires_at,
    requiresPasscode,
    unlocked: effectiveUnlocked,
  };

  if (!effectiveUnlocked) {
    return base;
  }

  const fieldRows = deps.db
    .prepare('SELECT * FROM signature_fields WHERE envelope_id = ?')
    .all(row.id) as unknown as FieldRow[];

  base.pageCount = row.page_count;
  base.fields = fieldRows.map<SignatureFieldView>((f) => ({
    id: f.id,
    role: f.role,
    pageIndex: f.page_index,
    xRatio: f.x_ratio,
    yRatio: f.y_ratio,
    widthRatio: f.width_ratio,
    heightRatio: f.height_ratio,
    includeDate: f.include_date === 1,
    signedAt: f.signed_at,
    imageUrl:
      f.role === 'initiator' && f.signature_image_path
        ? `/api/sign/${encodeURIComponent(signToken)}/fields/${encodeURIComponent(f.id)}/image`
        : null,
  }));

  if (row.status === 'completed') {
    base.signedSha256 = row.signed_sha256;
    base.completedAt = row.completed_at;
    base.downloadUrl = `/api/sign/${encodeURIComponent(signToken)}/download`;
  }

  return base;
}

/** 校验房东查看口令 */
export function verifySignPasscode(
  deps: ServiceDeps,
  signToken: string,
  passcode: string,
  meta: RequestMeta,
): { ok: boolean; envelopeId: string } {
  const row = getEnvelopeBySignToken(deps.db, signToken);
  if (!row.passcode_hash) {
    return { ok: true, envelopeId: row.id };
  }
  const ok = verifyPasscode(String(passcode ?? '').trim(), row.passcode_hash);
  if (ok) {
    recordAudit(deps.db, row.id, 'unlocked', 'counterparty', meta.ip, meta.userAgent ?? null);
  } else {
    recordAudit(deps.db, row.id, 'unlock_failed', 'counterparty', meta.ip, meta.userAgent ?? null);
  }
  return { ok, envelopeId: row.id };
}

/** 获取待签 PDF（供房东端预览） */
export function getSignDocumentPdf(
  deps: ServiceDeps,
  signToken: string,
  unlocked: boolean,
): Buffer {
  const row = getEnvelopeBySignToken(deps.db, signToken);
  assertSignAuthorized(row, unlocked);
  if (row.status === 'completed') {
    throw new AppError('合同已完成签署，请直接下载最终版 PDF', 'ALREADY_COMPLETED', 409);
  }
  if (row.status !== 'pending_counterparty') {
    throw new AppError('该签署链接已失效', 'INVALID_STATE', 409);
  }
  const absPath = resolveDataPath(deps.config.dataDir, row.original_pdf_path);
  return fs.readFileSync(absPath);
}

/** 获取发起方签名图片（供房东签署前核对真实笔迹） */
export function getInitiatorFieldImage(
  deps: ServiceDeps,
  signToken: string,
  fieldId: string,
  unlocked: boolean,
): Buffer {
  const row = getEnvelopeBySignToken(deps.db, signToken);
  assertSignAuthorized(row, unlocked);

  const field = deps.db
    .prepare(
      `SELECT * FROM signature_fields WHERE id = ? AND envelope_id = ? AND role = 'initiator'`,
    )
    .get(fieldId, row.id) as FieldRow | undefined;

  if (!field || !field.signature_image_path) {
    throw new AppError('未找到发起方签名图像', 'NOT_FOUND', 404);
  }
  const absPath = resolveDataPath(deps.config.dataDir, field.signature_image_path);
  if (!fs.existsSync(absPath)) {
    throw new AppError('签名图像文件不存在', 'NOT_FOUND', 404);
  }
  return fs.readFileSync(absPath);
}

/** 房东提交签名：互斥锁 + 临时文件 + SQLite 条件更新 + 原子重命名 */
export async function submitCounterpartySignature(
  deps: ServiceDeps,
  signToken: string,
  unlocked: boolean,
  signatureDataUrl: string,
  meta: RequestMeta,
): Promise<SubmitSignatureResponse> {
  const initialRow = getEnvelopeBySignToken(deps.db, signToken);
  assertSignAuthorized(initialRow, unlocked);

  let counterpartyPng: Buffer;
  try {
    counterpartyPng = validateSignaturePng(signatureDataUrl);
  } catch (err) {
    if (err instanceof FileValidationError) {
      throw new AppError(err.message, err.code, err.status);
    }
    throw err;
  }

  return withEnvelopeLock(initialRow.id, async () => {
    const row = refreshExpirationIfNeeded(
      deps.db,
      deps.db.prepare('SELECT * FROM envelopes WHERE id = ?').get(initialRow.id) as unknown as EnvelopeRow,
    );

    if (row.status !== 'pending_counterparty') {
      const msg =
        row.status === 'completed'
          ? '该合同已完成签署，无需重复提交'
          : row.status === 'voided'
            ? '该合同已被发起方作废'
            : '该签署链接已过期';
      throw new AppError(msg, 'INVALID_STATE', 409);
    }

    const fields = deps.db
      .prepare('SELECT * FROM signature_fields WHERE envelope_id = ?')
      .all(row.id) as unknown as FieldRow[];
    const initField = fields.find((f) => f.role === 'initiator' && f.signature_image_path);
    if (!initField || !initField.signature_image_path) {
      throw new AppError('合同缺少发起方签名数据', 'DATA_CORRUPTED', 500);
    }

    const initAudit = deps.db
      .prepare(
        `SELECT ip_address, user_agent, created_at FROM audit_events WHERE envelope_id = ? AND event_type = 'published' ORDER BY created_at DESC LIMIT 1`,
      )
      .get(row.id) as { ip_address: string | null; user_agent: string | null; created_at: string } | undefined;

    const absOriginalPdf = resolveDataPath(deps.config.dataDir, row.original_pdf_path);
    const absInitPng = resolveDataPath(deps.config.dataDir, initField.signature_image_path);
    const envDir = path.dirname(absOriginalPdf);
    const relCounterPng = path.join('envelopes', row.id, 'counterparty.png');
    const relSignedPdf = path.join('envelopes', row.id, 'signed.pdf');
    const tmpCounterPng = path.join(envDir, 'counterparty.tmp.png');
    const tmpSignedPdf = path.join(envDir, 'signed.tmp.pdf');
    const finalCounterPng = path.join(envDir, 'counterparty.png');
    const finalSignedPdf = path.join(envDir, 'signed.pdf');

    const nowIso = new Date().toISOString();

    try {
      fs.writeFileSync(tmpCounterPng, counterpartyPng);

      const finalized = await finalizeSignedPdf({
        originalPdfBytes: fs.readFileSync(absOriginalPdf),
        envelopeId: row.id,
        title: row.title,
        initiatorName: row.initiator_name,
        counterpartyName: row.counterparty_name,
        originalSha256: row.original_sha256,
        initiatorSignedAt: initField.signed_at ?? initAudit?.created_at ?? row.created_at,
        initiatorIp: initAudit?.ip_address ?? null,
        initiatorUserAgent: initAudit?.user_agent ?? null,
        counterpartySignedAt: nowIso,
        counterpartyIp: meta.ip,
        counterpartyUserAgent: meta.userAgent ?? null,
        fields: fields.map((f) => ({
          role: f.role,
          pageIndex: f.page_index,
          xRatio: f.x_ratio,
          yRatio: f.y_ratio,
          widthRatio: f.width_ratio,
          heightRatio: f.height_ratio,
          includeDate: f.include_date === 1,
        })),
        initiatorSignaturePng: fs.readFileSync(absInitPng),
        counterpartySignaturePng: counterpartyPng,
        p12Buffer: deps.p12Buffer,
        p12Passphrase: deps.p12Passphrase,
        cjkFontPath: deps.config.cjkFontPath || undefined,
      });

      fs.writeFileSync(tmpSignedPdf, finalized.signedPdfBytes);

      deps.db.exec('BEGIN IMMEDIATE;');
      try {
        const upd = deps.db
          .prepare(`
            UPDATE envelopes
            SET status = 'completed', signed_pdf_path = ?, signed_sha256 = ?, completed_at = ?
            WHERE id = ? AND status = 'pending_counterparty' AND (expires_at IS NULL OR expires_at > ?)
          `)
          .run(relSignedPdf, finalized.signedSha256, nowIso, row.id, nowIso);

        if (upd.changes !== 1) {
          deps.db.exec('ROLLBACK;');
          fs.rmSync(tmpCounterPng, { force: true });
          fs.rmSync(tmpSignedPdf, { force: true });
          throw new AppError('合同状态已变更（可能已完成、作废或过期）', 'CONFLICT', 409);
        }

        deps.db
          .prepare(`
            UPDATE signature_fields
            SET signed_at = ?, signature_image_path = ?
            WHERE envelope_id = ? AND role = 'counterparty'
          `)
          .run(nowIso, relCounterPng, row.id);

        recordAudit(deps.db, row.id, 'signed', 'counterparty', meta.ip, meta.userAgent ?? null, undefined, nowIso);
        recordAudit(deps.db, row.id, 'completed', 'system', meta.ip, meta.userAgent ?? null, {
          signedSha256: finalized.signedSha256,
        }, nowIso);

        deps.db.exec('COMMIT;');
      } catch (dbErr) {
        try {
          deps.db.exec('ROLLBACK;');
        } catch {
          // 忽略重复回滚错误
        }
        throw dbErr;
      }

      // 原子重命名临时文件为正式产物
      fs.renameSync(tmpCounterPng, finalCounterPng);
      fs.renameSync(tmpSignedPdf, finalSignedPdf);

      return {
        status: 'completed',
        completedAt: nowIso,
        signedSha256: finalized.signedSha256,
        downloadUrl: `/api/sign/${encodeURIComponent(signToken)}/download`,
      };
    } catch (err) {
      fs.rmSync(tmpCounterPng, { force: true });
      fs.rmSync(tmpSignedPdf, { force: true });
      throw err;
    }
  });
}

/** 下载最终已签名 PDF（房东端） */
export function getSignDownload(
  deps: ServiceDeps,
  signToken: string,
  unlocked: boolean,
): { bytes: Buffer; filename: string } {
  const row = getEnvelopeBySignToken(deps.db, signToken);
  assertSignAuthorized(row, unlocked);
  if (row.status !== 'completed' || !row.signed_pdf_path) {
    throw new AppError('合同尚未签署完成，暂时无法下载', 'NOT_COMPLETED', 409);
  }
  const absPath = resolveDataPath(deps.config.dataDir, row.signed_pdf_path);
  const safeBase = row.title.replace(/[\\/:*?"<>|]/g, '_') || 'signed-contract';
  return { bytes: fs.readFileSync(absPath), filename: `${safeBase}_已签署.pdf` };
}
