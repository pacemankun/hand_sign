import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_EXPIRE_DAYS } from '@hand-sign/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '../..');

export interface AppServerConfig {
  port: number;
  publicBaseUrl: string;
  adminPasscode: string;
  dataDir: string;
  maxFileSizeMb: number;
  maxTotalUploadMb: number;
  maxPages: number;
  defaultExpireDays: number;
  cjkFontPath: string;
}

export interface LoadConfigOptions {
  cwd?: string;
  repoRoot?: string;
}

/** 轻量解析 .env 文件，不覆盖已存在的环境变量 */
function loadDotEnvIfPresent(envPath: string): boolean {
  if (!fs.existsSync(envPath)) return false;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
  return true;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

/** 加载服务端配置；优先查找 cwd/.env 与仓库根目录 .env，并将相对 DATA_DIR 锚定到配置所在目录 */
export function loadConfig(env?: NodeJS.ProcessEnv, options?: LoadConfigOptions): AppServerConfig {
  const cwd = options?.cwd ?? process.cwd();
  const repoRoot = options?.repoRoot ?? DEFAULT_REPO_ROOT;
  let baseDir = repoRoot;

  if (!env) {
    const cwdEnv = path.resolve(cwd, '.env');
    const rootEnv = path.resolve(repoRoot, '.env');
    if (loadDotEnvIfPresent(cwdEnv)) {
      baseDir = path.dirname(cwdEnv);
    } else if (rootEnv !== cwdEnv && loadDotEnvIfPresent(rootEnv)) {
      baseDir = path.dirname(rootEnv);
    }
  }

  const source = env ?? process.env;
  const dataDirRaw = source.DATA_DIR?.trim() || './data';
  const resolvedDataDir = path.isAbsolute(dataDirRaw)
    ? path.resolve(dataDirRaw)
    : path.resolve(baseDir, dataDirRaw);

  return {
    port: parsePositiveInt(source.PORT, 3000),
    publicBaseUrl: (source.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, ''),
    adminPasscode: (source.ADMIN_PASSCODE ?? '').trim(),
    dataDir: resolvedDataDir,
    maxFileSizeMb: parsePositiveInt(source.MAX_FILE_SIZE_MB, 20),
    maxTotalUploadMb: parsePositiveInt(source.MAX_TOTAL_UPLOAD_MB, 60),
    maxPages: parsePositiveInt(source.MAX_PAGES, 50),
    defaultExpireDays: parsePositiveInt(source.DEFAULT_EXPIRE_DAYS, DEFAULT_EXPIRE_DAYS),
    cjkFontPath: (source.CJK_FONT_PATH ?? '').trim(),
  };
}
