/** 共享业务常量 */
export const DEFAULT_INITIATOR_NAME = '乙方（租客）';
export const DEFAULT_COUNTERPARTY_NAME = '甲方（房东）';
export const PASSCODE_MIN_LEN = 4;
export const PASSCODE_MAX_LEN = 6;
export const MIN_EXPIRE_DAYS = 1;
export const MAX_EXPIRE_DAYS = 30;
export const DEFAULT_EXPIRE_DAYS = 7;
export const SHANGHAI_TIMEZONE = 'Asia/Shanghai';
export const MAX_SIGNATURE_PNG_BYTES = 2 * 1024 * 1024;

/** 合同状态枚举 */
export type EnvelopeStatus =
  | 'draft'
  | 'pending_counterparty'
  | 'completed'
  | 'voided'
  | 'expired';

/** 签署方角色 */
export type SignerRole = 'initiator' | 'counterparty';

/** 审计事件类型 */
export type AuditEventType =
  | 'created'
  | 'published'
  | 'viewed'
  | 'unlock_failed'
  | 'unlocked'
  | 'signed'
  | 'completed'
  | 'voided'
  | 'expired';

/** 公开配置 */
export interface AppConfig {
  adminPasscodeRequired: boolean;
  adminAuthenticated: boolean;
  maxFileSizeMb: number;
  maxTotalUploadMb: number;
  maxPages: number;
  defaultExpireDays: number;
}

/** 创建签名位时的输入结构（左上角归一化比例坐标） */
export interface SignatureFieldInput {
  role: SignerRole;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  includeDate: boolean;
}

/** 返回给前端的签名位视图 */
export interface SignatureFieldView extends SignatureFieldInput {
  id: string;
  signedAt?: string | null;
  /** 仅当已解锁且 role === 'initiator' 时返回签名图像接口地址 */
  imageUrl?: string | null;
}

/** 审计事件视图 */
export interface AuditEventView {
  id: string;
  eventType: AuditEventType;
  actorRole: SignerRole | 'system';
  ipAddress: string | null;
  userAgent: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

/** 步骤 1 上传后响应 */
export interface PrepareEnvelopeResponse {
  id: string;
  pageCount: number;
  originalFilename: string;
  originalSha256: string;
}

/** 步骤 3 发布请求 */
export interface PublishEnvelopeRequest {
  title: string;
  initiatorName: string;
  counterpartyName: string;
  counterpartyPasscode?: string;
  expireDays: number;
  fields: SignatureFieldInput[];
  signatureDataUrl: string;
}

/** 步骤 3 发布响应 */
export interface PublishEnvelopeResponse {
  adminToken: string;
  signToken: string;
  adminUrl: string;
  signUrl: string;
  expiresAt: string;
  shareText: string;
  hasPasscode: boolean;
}

/** 管理页响应 */
export interface ManageEnvelopeResponse {
  id: string;
  title: string;
  status: EnvelopeStatus;
  initiatorName: string;
  counterpartyName: string;
  originalFilename: string;
  pageCount: number;
  originalSha256: string;
  signedSha256: string | null;
  hasPasscode: boolean;
  expiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
  fieldsSummary: {
    initiatorCount: number;
    counterpartyCount: number;
  };
  auditEvents: AuditEventView[];
  /** 仅 pending_counterparty 状态下解密返回 */
  signUrl?: string;
  /** 仅 pending_counterparty 状态下返回，且绝不含明文口令 */
  shareText?: string;
  downloadUrl?: string;
}

/** 房东签署页视图响应（未解锁时不返回 pageCount/fields） */
export interface SignEnvelopeViewResponse {
  title: string;
  status: EnvelopeStatus;
  initiatorName: string;
  counterpartyName: string;
  expiresAt: string | null;
  requiresPasscode: boolean;
  unlocked: boolean;
  pageCount?: number;
  fields?: SignatureFieldView[];
  signedSha256?: string | null;
  completedAt?: string | null;
  downloadUrl?: string;
}

/** 房东提交签署成功响应 */
export interface SubmitSignatureResponse {
  status: 'completed';
  completedAt: string;
  signedSha256: string;
  downloadUrl: string;
}

/** 统一错误响应 */
export interface ApiErrorResponse {
  error: string;
  code: string;
}
