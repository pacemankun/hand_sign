import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import forge from 'node-forge';

const SCRYPT_KEYLEN = 64;
const SESSION_KEY_BYTES = 32;

/** 计算 SHA-256 十六进制摘要 */
export function sha256Hex(input: string | Uint8Array): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/** 生成 256-bit 随机 base64url 令牌 */
export function generateToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** 恒定时间字符串比较 */
export function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // 仍做一次无效比较以减少长度时序差异
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/** 使用 scrypt + 16 字节随机盐哈希口令 */
export function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(passcode, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

/** 校验口令哈希 */
export function verifyPasscode(passcode: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'base64url');
    const expected = Buffer.from(parts[2], 'base64url');
    if (salt.length < 8 || expected.length !== SCRYPT_KEYLEN) return false;
    const actual = crypto.scryptSync(passcode, salt, SCRYPT_KEYLEN);
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 确保本地 32 字节服务端密钥存在并设置 0600 权限 */
export function ensureSessionKey(dataDir: string): Buffer {
  const certDir = path.join(dataDir, 'certs');
  fs.mkdirSync(certDir, { recursive: true });
  const keyPath = path.join(certDir, 'session.key');
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length === SESSION_KEY_BYTES) {
      return key;
    }
  }
  const key = crypto.randomBytes(SESSION_KEY_BYTES);
  fs.writeFileSync(keyPath, key.toString('base64'), { mode: 0o600 });
  fs.chmodSync(keyPath, 0o600);
  return key;
}

/** 派生用于加密 signToken 的独立 AES-256 密钥 */
function deriveTokenEncKey(sessionKey: Buffer): Buffer {
  return crypto.createHmac('sha256', sessionKey).update('hand_sign:sign_token_aes_v1').digest();
}

/** 使用 AES-256-GCM 加密敏感令牌 */
export function encryptToken(plain: string, sessionKey: Buffer): string {
  const aesKey = deriveTokenEncKey(sessionKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

/** 解密 AES-256-GCM 密文 */
export function decryptToken(encoded: string, sessionKey: Buffer): string {
  const parts = encoded.split(':');
  if (parts.length !== 3) {
    throw new Error('无效的令牌密文格式');
  }
  const aesKey = deriveTokenEncKey(sessionKey);
  const iv = Buffer.from(parts[0], 'base64url');
  const authTag = Buffer.from(parts[1], 'base64url');
  const ciphertext = Buffer.from(parts[2], 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
  decipher.setAuthTag(authTag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

/** 生成 HMAC-SHA256 签名的 Cookie 值 */
export function signCookieValue(payload: string, sessionKey: Buffer): string {
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', sessionKey).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

/** 验证 HMAC-SHA256 签名的 Cookie 值 */
export function verifyCookieValue(cookieVal: string | undefined, sessionKey: Buffer): string | null {
  if (!cookieVal) return null;
  const dotIdx = cookieVal.indexOf('.');
  if (dotIdx <= 0 || dotIdx === cookieVal.length - 1) return null;
  const encoded = cookieVal.slice(0, dotIdx);
  const sig = cookieVal.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac('sha256', sessionKey).update(encoded).digest('base64url');
  if (!safeEqualString(sig, expectedSig)) return null;
  try {
    return Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

/** 确保自签名 RSA-2048 X.509 PKCS#12 证书存在（使用 node-forge 避免 OpenSSL 4 算法兼容问题） */
export function ensureSigningCertificate(dataDir: string): {
  p12Buffer: Buffer;
  passphrase: string;
} {
  const certDir = path.join(dataDir, 'certs');
  fs.mkdirSync(certDir, { recursive: true });
  const p12Path = path.join(certDir, 'signing.p12');
  const passPath = path.join(certDir, 'signing.pass');

  if (fs.existsSync(p12Path) && fs.existsSync(passPath)) {
    return {
      p12Buffer: fs.readFileSync(p12Path),
      passphrase: fs.readFileSync(passPath, 'utf8').trim(),
    };
  }

  const passphrase = crypto.randomBytes(24).toString('base64url');
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = crypto.randomBytes(16).toString('hex');

  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 60 * 1000);
  cert.validity.notAfter = new Date(now.getFullYear() + 10, now.getMonth(), now.getDate());

  const attrs = [
    { name: 'commonName', value: 'HandSign Self-Hosted Signer' },
    { name: 'organizationName', value: 'HandSign Self-Hosted' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  // 显式指定 3des 以确保与 @signpdf/signer-p12 和 node-forge 解析完全兼容
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], passphrase, {
    algorithm: '3des',
    friendlyName: 'HandSign Self-Hosted Signer',
  });
  const p12Der = forge.asn1.toDer(p12Asn1).getBytes();
  const p12Buffer = Buffer.from(p12Der, 'binary');

  fs.writeFileSync(passPath, passphrase, { mode: 0o600 });
  fs.chmodSync(passPath, 0o600);
  fs.writeFileSync(p12Path, p12Buffer, { mode: 0o600 });
  fs.chmodSync(p12Path, 0o600);

  return { p12Buffer, passphrase };
}
