import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** 初始化 SQLite 数据库（启用 WAL 与外键约束）并自动建表 */
export function initDb(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'hand_sign.db');
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS envelopes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      initiator_name TEXT NOT NULL,
      counterparty_name TEXT NOT NULL,
      admin_token_hash TEXT UNIQUE,
      sign_token_hash TEXT UNIQUE,
      sign_token_encrypted TEXT,
      passcode_hash TEXT,
      original_filename TEXT NOT NULL,
      original_pdf_path TEXT NOT NULL,
      original_sha256 TEXT NOT NULL,
      signed_pdf_path TEXT,
      signed_sha256 TEXT,
      page_count INTEGER NOT NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS signature_fields (
      id TEXT PRIMARY KEY,
      envelope_id TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      page_index INTEGER NOT NULL,
      x_ratio REAL NOT NULL,
      y_ratio REAL NOT NULL,
      width_ratio REAL NOT NULL,
      height_ratio REAL NOT NULL,
      include_date INTEGER NOT NULL DEFAULT 1,
      signed_at TEXT,
      signature_image_path TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fields_envelope ON signature_fields(envelope_id);

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      envelope_id TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_envelope ON audit_events(envelope_id);
  `);

  return db;
}

/** 清理超过 24 小时未发布的草稿记录及对应磁盘目录 */
export function cleanupExpiredDrafts(
  db: DatabaseSync,
  dataDir: string,
  now: Date = new Date(),
): number {
  const cutoffIso = new Date(now.getTime() - DRAFT_TTL_MS).toISOString();
  const rows = db
    .prepare(`SELECT id FROM envelopes WHERE status = 'draft' AND created_at < ?`)
    .all(cutoffIso) as Array<{ id: string }>;

  if (rows.length === 0) return 0;

  const delStmt = db.prepare(`DELETE FROM envelopes WHERE id = ? AND status = 'draft'`);
  let removed = 0;

  for (const row of rows) {
    // 防御性校验目录名，避免异常数据导致路径穿越
    if (!/^[a-zA-Z0-9_-]+$/.test(row.id)) continue;
    const result = delStmt.run(row.id);
    if (result.changes > 0) {
      removed += 1;
      const envDir = path.join(dataDir, 'envelopes', row.id);
      fs.rmSync(envDir, { recursive: true, force: true });
    }
  }

  return removed;
}
