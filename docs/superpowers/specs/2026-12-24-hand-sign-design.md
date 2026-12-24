# hand_sign 精简版异地租房合同在线双签系统 — 设计文档

- **日期**：2026-12-24
- **状态**：待审阅批准（批准后进入实现计划与编码阶段）
- **仓库目标**：`pacemankun/hand_sign`（GitHub 公开仓库，MIT 开源）

---

## 1. 背景与目标（Intent & Why）

租客与外地房东签署**内容已定稿、只差签字**的租房合同时，传统方式需要双方各自打印、手写签字、拍照或来回邮寄纸质件，耗时且版本难以统一。

本项目旨在构建一个**极简、零门槛、自托管**的在线电子双签系统：
- 发起方（如租客）上传已定稿的合同文件，在页面上指定双方签名位置并先完成己方手写签名，生成一个专属签署链接发给微信里的外地房东。
- 对方无需注册、无需登录，在手机微信或浏览器中点开链接即可浏览合同、手写签字并提交。
- 双方签完后系统自动锁定合同，精确合入双方签名与可选日期，在末尾附上一页《电子签署存证记录》，并写入标准 PDF 数字签名（防篡改），双方均可下载保存同一份最终 PDF。
- **运行目标**：常驻运行在用户家中 24 小时开机的 Mac mini 上，通过 Cloudflare Tunnel 对外暴露公网 HTTPS 域名；同时保持零云厂商绑定，方便开源社区一键自托管部署。

---

## 2. 范围边界（Goals / Non-Goals / Anti-Goals）

### 2.1 目标（Goals）
1. **文件上传与标准化**：支持上传已定稿的 **PDF** 或 **多张 JPG/PNG 图片**（按用户排序自动拼合为多页标准 A4 比例 PDF，正确处理图片 EXIF 方向与等比缩放）。
2. **可视化签署位标注**：发起方可在合同任意页点击/拖拽放置并调整双方签名位（默认角色名「乙方（租客）」「甲方（房东）」，可自定义改名）；支持同一方放置**多个签名位**（如骑缝/多处落款），每个签名位可选勾选自动带入签署日期（`YYYY-MM-DD`）。
3. **发起方先签与链接生成**：发起方在创建流程中完成己方手写签名并提交发布，系统生成「发起方管理链接」与「房东专属签署链接」，支持可选设置 **4~6 位房东查看口令**，并提供**一键复制的微信发送文案**。
4. **房东微信端零门槛签字**：点开链接 → 口令校验（若有）→ 浏览合同（底部悬浮引导按钮一键跳转到待签位置）→ 移动端全屏/横屏友好手写签字画板 → 二次确认提交。
5. **自动锁定、合成与防篡改存证**：双方均签署后合同立即锁定不可再改，自动生成最终 PDF：
   - 正文精确合入双方签名图片及可选日期；
   - 末尾追加中文《电子签署存证记录》页（含合同元信息、双方签署时间、IP、设备摘要、原文件 SHA-256 与生效状态）；
   - 使用本地自签名 X.509 PKCS#12 证书写入标准 PDF 数字签名（CMS/PAdES 字节范围防篡改签名）。
6. **共同下载与核验**：签署完成后，房东可在完成页直接下载最终 PDF，发起方可在管理页随时下载同一份 PDF，并展示原文件与最终文件的 SHA-256 指纹供双方核对。
7. **发起权限保护**：支持通过 `.env` 配置全局发起口令 `ADMIN_PASSCODE`（通过公网 Tunnel 暴露时强烈建议开启），防止陌生人滥用发起接口占用 Mac mini 磁盘；**房东打开专属签署链接无需 `ADMIN_PASSCODE`**。

### 2.2 非目标（Non-Goals，v1 精简版不做）
- 不做用户注册、账号登录、多租户或组织权限管理。
- 不做合同正文编辑、表单填空控件（文本框/身份证输入框/复选框/下拉框）或合同模板库。
- 不做 3 方及以上复杂串/并行审批流转（专注 2 方双签）。
- 不做 Word（`.docx`）服务端转换（前端上传区明确提示用户先导出 PDF 或拍照上传图片）。
- 不做红手印/企业公章库管理（手写签名已覆盖精简版场景）。
- 不接入第三方收费 CA 实名认证、短信验证码或司法区块链存证（**界面与存证页须如实声明**：本系统提供技术防篡改与签署操作留痕，不等同于第三方权威 CA 实名出证或司法区块链存证）。

### 2.3 反目标（Anti-Goals，出现即视为失败）
- 微信内置浏览器中画板卡顿、误触上下滚动页面，或房东翻页找不到签名框。
- 签名合入最终 PDF 时出现明显坐标偏移、拉伸变形或因页面 `/Rotate` 旋转而贴错位置。
- 并发重复提交（如弱网双击）导致合同状态错乱、审计记录重复或最终 PDF 被覆盖。
- 使用可枚举自增 ID 泄露他人租房合同；或在 Cloudflare Tunnel 代理下所有审计 IP 全部记录成 `127.0.0.1`。

---

## 3. 技术方案对比（Approaches）

| 方案 | 核心架构 | 优点 | 权衡 / 不选原因 |
| --- | --- | --- | --- |
| **方案 A（已选定）** | Node.js 全栈单体（React + Vite + TypeScript + Hono + `node:sqlite` + 本地文件存储） | 微信点链接直接签体验最佳；Node 运行时对 PDF 合成与 X.509 数字签名零限制；单端口启动与 Mac mini + Cloudflare Tunnel 天然契合；开源自托管无云厂商绑定 | 长期 24 小时访问依赖常驻主机（用户家中已有 24h Mac mini + Cloudflare Tunnel，完全消除此短板） |
| 方案 B | Cloudflare Workers + D1 + R2 | 免运维、全球 HTTPS | Edge 运行时对部分 PDF 数字签名库支持受限；`workers.dev` 国内微信直连稳定性差（通常需额外域名与配置） |
| 方案 C | 纯前端无后端静态网页（GitHub Pages） | 零服务器、零存储，文件不出本地 | 无法“发一个链接直接签”，房东需经历“收文件→打开网页上传→签字→导出→回传”，对非技术用户门槛过高 |

**选定理由**：方案 A 完美匹配用户现有硬件条件（24 小时 Mac mini + Cloudflare Tunnel）和微信端零门槛双签体验，同时具备最佳的开源可复用性。

---

## 4. 系统架构与技术选型（Architecture & Tech Stack）

### 4.1 仓库目录规划 `【设计决策】`
```text
hand_sign/
├── client/                 # 前端 SPA（React + Vite + TypeScript + Tailwind CSS）
│   ├── src/
│   └── index.html
├── server/                 # 后端服务（Node.js + TypeScript + Hono + @hono/node-server）
│   └── src/
├── shared/                 # 前后端共享类型定义、状态枚举与校验常量
├── data/                   # 运行期 SQLite DB、上传/合成文件与签名证书（加入 .gitignore）
├── docs/
│   └── superpowers/specs/  # 设计文档
├── .env.example
└── package.json            # npm workspaces 或统一脚本管理前后端构建与启动
```

### 4.2 核心技术栈选型 `【设计决策】`
- **运行时要求**：Node.js `>= 22.5`（当前开发机为 `v26.13.1`）。
- **后端框架**：`hono` + `@hono/node-server`，轻量、原生 TypeScript 友好、静态文件托管简单。
- **数据库**：Node.js 内置 `node:sqlite`（`DatabaseSync`），启动时自动执行建表并开启 `PRAGMA journal_mode = WAL;`、`PRAGMA foreign_keys = ON;`。零 C++ 原生编译依赖，跨 macOS Apple Silicon / Linux 开箱即用。
- **前端 PDF 预览**：`pdfjs-dist`，**强制将 worker 脚本随 Vite 构建自托管**（禁止引用外网 CDN），确保国内微信内置浏览器稳定加载。
- **PDF 合成与图片拼接**：`pdf-lib` + `@pdf-lib/fontkit`。`【设计决策】` 多张 JPG/PNG 图片的 EXIF 方向纠偏与超大图压缩（长边限制 2400px 以内）在**浏览器端上传前完成**，使后端保持纯 JS、零 C++ 原生编译依赖（不引入 `sharp`），再由服务端按顺序合成为 A4 比例（595.28 × 841.89 pt）PDF。
- **PDF 数字签名**：`@signpdf/signpdf` + `@signpdf/signer-p12` + `@signpdf/placeholder-pdf-lib` + `node-forge`。
  - 首次启动检测 `${DATA_DIR}/certs/signing.p12`；若不存在，则通过 `node-forge` 自动生成 RSA-2048 自签名 X.509 证书（有效期 10 年，CN 为 `HandSign Self-Hosted Signer`），以 PKCS#12 格式与随机密码（保存于同目录受限权限 `.pass` 文件，权限 `0600`）落盘复用。
  - **关键选型理由**：使用 `node-forge` 生成 P12 可避免 OpenSSL 3/4 默认加密算法与 `node-forge` 解析器不兼容的问题（本机为 OpenSSL 4.1.0）。
- **中文存证页字体策略**：
  - 使用 `@pdf-lib/fontkit` 注册并嵌入 TTF/OTF 中文字体；
  - 优先读取环境变量 `CJK_FONT_PATH`；
  - 未指定时按常见路径自动探测系统可用中文字体（macOS：如 `/System/Library/Fonts/STHeiti Medium.ttc` 或 `PingFang.ttc` / `Supplemental/Arial Unicode.ttf`；Linux：如 Noto Sans CJK / WenQuanYi），实现阶段须实测确认 `fontkit` 能稳定子集化嵌入；
  - 若目标环境无任何可用中文字体，**优雅降级为英文标签**并在日志打印告警，绝不抛错中断签署流程。

### 4.3 单端口运行与 Cloudflare Tunnel 适配
- **开发模式**：Vite 开发服务器监听前端端口（如 `5173`），将 `/api` 代理至后端开发端口（如 `3000`）。
- **生产模式**：`npm run build` 编译前端至 `client/dist`、编译后端至 `server/dist`；单一 Node 进程监听 `PORT`（默认 `3000`），同时承载 `/api/*`、静态资源托管与前端 SPA 路由回退（`/manage/*`、`/sign/*` 返回 `index.html`）。
- **Cloudflare Tunnel 配置**：只需配置一条 ingress 规则将域名指向 `http://localhost:3000`。
- **真实客户端 IP 提取顺序**：
  1. `CF-Connecting-IP`（Cloudflare Tunnel 注入的真实访客 IP）
  2. `X-Forwarded-For` 第一项（去除首尾空白）
  3. Socket `remoteAddress`
- **对外链接拼接顺序**：
  1. 环境变量 `PUBLIC_BASE_URL`（去掉末尾 `/`）
  2. `${X-Forwarded-Proto || 'http'}://${Host}`

### 4.4 环境变量规范（`.env.example`）
| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 单进程 HTTP 服务监听端口 |
| `PUBLIC_BASE_URL` | 空（自动推导） | 公网访问域名，如 `https://sign.example.com` |
| `ADMIN_PASSCODE` | 空（不启用口令） | 发起新合同的全局管理口令，公网部署强烈建议设置 |
| `DATA_DIR` | `./data` | SQLite 数据库、合同文件、签名图与证书存储根目录 |
| `MAX_FILE_SIZE_MB` | `20` | **单文件**上传大小上限（MB） |
| `MAX_TOTAL_UPLOAD_MB` | `60` | 单次上传请求**总大小**上限（MB） |
| `MAX_PAGES` | `50` | 合成/上传 PDF 最大页数上限 |
| `DEFAULT_EXPIRE_DAYS` | `7` | 默认签署链接有效期（天） |
| `CJK_FONT_PATH` | 空（自动探测） | 自定义存证页中文字体文件绝对路径（TTF/OTF） |

---

## 5. 数据模型与状态机（Data Model & State Machine）

### 5.1 状态机流转
合法状态枚举：
- `draft`：已上传文档并生成标准 `original.pdf`，发起方正在标注签名位与签字，尚未发布。超过 **24 小时**未发布的草稿由后台定时任务（每小时检查一次及启动时执行一次）自动清理文件与记录。
- `pending_counterparty`：发起方已签字发布，等待房东签署。
- `completed`：房东已提交签署，最终 `signed.pdf` 已合成并写入数字签名，**永久锁定不可再改**。
- `voided`：发起方在房东签字前主动撤回/作废。
- `expired`：超过 `expires_at` 仍未完成签署。读取时若 `status === 'pending_counterparty'` 且当前时间大于 `expires_at`，实时判定为 `expired` 并按需落库更新状态与审计事件。

流转路径：
- `draft` → `pending_counterparty`（发起方发布）
- `pending_counterparty` → `completed`（房东提交签署，原子条件更新）
- `pending_counterparty` → `voided`（发起方作废）
- `pending_counterparty` → `expired`（超时过期）

### 5.2 SQLite 表结构
```sql
CREATE TABLE IF NOT EXISTS envelopes (
  id TEXT PRIMARY KEY,                    -- 不可枚举 UUID/随机 ID（用于草稿阶段与目录隔离）
  title TEXT NOT NULL,                    -- 合同标题，如「XX小区XX室租房合同」
  status TEXT NOT NULL,                   -- draft | pending_counterparty | completed | voided | expired
  initiator_name TEXT NOT NULL,           -- 默认「乙方（租客）」
  counterparty_name TEXT NOT NULL,        -- 默认「甲方（房东）」
  admin_token_hash TEXT UNIQUE,           -- 256-bit 管理令牌的 SHA-256 哈希（仅存单向哈希）
  sign_token_hash TEXT UNIQUE,            -- 256-bit 签署令牌的 SHA-256 哈希（用于校验索引）
  sign_token_encrypted TEXT,              -- 使用服务端密钥经 AES-256-GCM 加密保存的签署令牌（仅用于管理页重新复制原链接）
  passcode_hash TEXT,                     -- 可选 4~6 位房东口令（scrypt 盐值哈希，不存明文）
  original_filename TEXT NOT NULL,        -- 原始上传文件名（仅展示用，不作为落盘路径）
  original_pdf_path TEXT NOT NULL,        -- 相对 DATA_DIR 的路径，如 envelopes/{id}/original.pdf
  original_sha256 TEXT NOT NULL,          -- 标准化 original.pdf 的 SHA-256
  signed_pdf_path TEXT,                   -- 完成后写入，如 envelopes/{id}/signed.pdf
  signed_sha256 TEXT,                     -- 最终已签名 PDF 的 SHA-256
  page_count INTEGER NOT NULL,
  expires_at TEXT,                        -- ISO 8601 UTC 时间戳
  created_at TEXT NOT NULL,               -- ISO 8601 UTC 时间戳
  completed_at TEXT                       -- ISO 8601 UTC 时间戳
);

CREATE TABLE IF NOT EXISTS signature_fields (
  id TEXT PRIMARY KEY,
  envelope_id TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  role TEXT NOT NULL,                     -- initiator | counterparty
  page_index INTEGER NOT NULL,            -- 0-indexed 页码
  x_ratio REAL NOT NULL,                  -- 左上角 X 比例 [0, 1]
  y_ratio REAL NOT NULL,                  -- 左上角 Y 比例 [0, 1]
  width_ratio REAL NOT NULL,              -- 宽度比例 (0, 1]
  height_ratio REAL NOT NULL,             -- 高度比例 (0, 1]
  include_date INTEGER NOT NULL DEFAULT 1,-- 1=在签名框下方绘制 YYYY-MM-DD
  signed_at TEXT,                         -- 签署时间（ISO 8601 UTC）
  signature_image_path TEXT               -- 相对 DATA_DIR 的签名 PNG 路径
);
CREATE INDEX IF NOT EXISTS idx_fields_envelope ON signature_fields(envelope_id);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  envelope_id TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,               -- created | published | viewed | unlock_failed | unlocked | signed | completed | voided | expired
  actor_role TEXT NOT NULL,               -- initiator | counterparty | system
  ip_address TEXT,
  user_agent TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_envelope ON audit_events(envelope_id);
```

### 5.3 并发防重与原子落盘
房东提交签署（`POST /api/sign/:signToken/submit`）必须遵循以下原子流程，彻底杜绝并发双击覆盖或脏状态：
1. 进程内按 `envelope_id` 加轻量互斥锁（防止同一合同同时触发两次 PDF 合成）。
2. 先校验合同状态为 `pending_counterparty` 且未过期，验证所有签名字段合法。
3. 将房东签名 PNG 写入 `envelopes/{id}/counterparty.tmp.png`，生成最终合成并数字签名的 `envelopes/{id}/signed.tmp.pdf`，计算 `signed_sha256`。
4. 在 SQLite 事务内执行条件更新：
   ```sql
   UPDATE envelopes
   SET status = 'completed', signed_pdf_path = ?, signed_sha256 = ?, completed_at = ?
   WHERE id = ? AND status = 'pending_counterparty' AND expires_at > ?
   ```
5. 检查 `changes === 1`：
   - **成功**：在事务内更新 `counterparty` 的 `signature_fields`（`signed_at`、`signature_image_path`）并插入 `signed` 与 `completed` 审计事件；提交事务后原子重命名 `counterparty.tmp.png` → `counterparty.png`、`signed.tmp.pdf` → `signed.pdf`。
   - **失败（changes === 0）**：回滚事务，删除临时文件，返回 `409 Conflict`（提示合同已完成、已作废或已过期）。

---

## 6. 坐标系统与 PDF 合成/签名管线

### 6.1 归一化比例坐标与页面旋转映射
- **统一约定**：前端与后端统一采用**可视化页面（应用页面 `/Rotate` 旋转与 `CropBox` 裁切之后）的左上角为原点**，存储归一化比例：
  - `x_ratio`, `y_ratio ∈ [0, 1]`
  - `width_ratio`, `height_ratio ∈ (0, 1]`，且 `x_ratio + width_ratio ≤ 1`、`y_ratio + height_ratio ≤ 1`。
- **后端坐标还原**：`pdf-lib` 的绘制原点在未旋转页面的左下角。合成签名与日期时，必须读取目标页面的 `CropBox`（若无则用 `MediaBox`）以及 `page.getRotation().angle`（标准化为 `0 / 90 / 180 / 270`）：
  - 算出页面可视化宽高 `(visW, visH)`（当旋转 90° 或 270° 时宽高互换）；
  - 将归一化比例转为可视化空间左上角矩形 `(vx, vy, vw, vh)`；
  - 按旋转角度精确转换为 `pdf-lib` 底层坐标系 `(px, py)` 与绘制旋转角 `rotate`，保证预览页与最终 PDF 的签名落位误差 **< 2px**。
  - **实现阶段要求**：必须编写覆盖 `0° / 90° / 180° / 270°` 旋转页面的单元测试来验证坐标映射。

### 6.2 签名图与日期绘制规则 `【设计决策】`
- 手写签名 PNG 按原始纵横比**等比缩放并居中**绘制在目标签名框内，禁止拉伸变形。
- 若该字段 `include_date === 1`，在签名框正下方紧贴区域（预留约 2pt 间距，若超出页面底边则贴底内收）绘制 `YYYY-MM-DD` 日期（默认按 `Asia/Shanghai` 时区格式化）。
- 签名 PNG 在后端校验尺寸与魔数（必须为合法 PNG，限制单张不超过 2MB）。

### 6.3 最终 PDF 合成与数字签名管线顺序
1. 加载 `original.pdf`；
2. 嵌入发起方与房东的签名 PNG，按 6.1/6.2 规则绘制到对应页面（含可选日期）；
3. 在文档末尾追加 1 页 A4《电子签署存证记录》（中文，无可用中文字体时降级为英文），内容包括：
   - 合同标题、合同编号（`envelope.id`）、签署状态（已完成 / 已锁定）；
   - 双方角色名、各方签署时间（`Asia/Shanghai` 并附 UTC）、客户端 IP、设备/浏览器摘要（精简 User-Agent）；
   - 原始标准化 PDF SHA-256 指纹；
   - 明确声明：“本文件由自托管电子签名系统生成，已附加本地 X.509 自签名数字签名以验证签后未被篡改。本存证页提供技术留痕，不等同于第三方权威 CA 实名认证或司法区块链存证。”
4. 调用 `@signpdf/placeholder-pdf-lib` 的 `pdflibAddPlaceholder` 插入数字签名占位符（`Reason` / `Name` / `ContactInfo` / `Location`），使用 `pdfDoc.save({ useObjectStreams: false })` 导出字节流；
   - **关键约束**：`useObjectStreams: false` 是兼容 `@signpdf` 的硬性要求，不可遗漏。
5. 调用 `@signpdf/signpdf` + `P12Signer` 写入真实数字签名字节流；
6. 计算最终字节流的 `SHA-256`（即 `signed_sha256`），写入临时文件后走 5.3 的原子落盘流程。

---

## 7. 核心接口设计（API Contract）

所有接口前缀为 `/api`，统一返回 JSON（文件流接口除外）。错误响应统一格式：`{ "error": "中文提示信息", "code": "ERROR_CODE" }`。

| 方法与路径 | 鉴权方式 | 请求要点 | 响应要点 |
| --- | --- | --- | --- |
| `GET /api/config` | 公开 | 无 | `{ adminPasscodeRequired, maxFileSizeMb, maxPages, defaultExpireDays }` |
| `POST /api/admin/verify` | 公开（限流） | `{ passcode }` | 校验通过下发 HttpOnly Session Cookie（`SameSite=Lax`，有效期 24h，HMAC 签名），返回 `{ ok: true }` |
| `POST /api/envelopes/prepare` | 发起权限（若开启 `ADMIN_PASSCODE`） | `multipart/form-data`，字段 `files`（1 个 PDF，或多张前端已纠偏/压缩的 JPG/PNG，按顺序） | 魔数校验、单文件与总体积校验、特殊 PDF 防御处理（见下方说明），合并生成 `original.pdf` 并建 `draft`，返回 `{ id, pageCount, originalFilename, originalSha256 }` |
| `GET /api/envelopes/:id/original.pdf` | 发起权限 + 草稿存在 | 无 | 流式返回标准化 PDF（供发起向导步骤 2 预览） |
| `POST /api/envelopes/:id/publish` | 发起权限 | JSON：`title`, `initiatorName`, `counterpartyName`, `counterpartyPasscode?`（4~6 位数字或字母，可空）, `expireDays`（1~30）, `fields[]`（含 `role`, `pageIndex`, `xRatio`, `yRatio`, `widthRatio`, `heightRatio`, `includeDate`）, `signatureDataUrl`（initiator PNG） | 至少需包含双方各 1 个签名位；生成 256-bit `adminToken`（仅存 SHA-256 哈希）与 `signToken`（存哈希 + AES-256-GCM 密文）；返回 `{ adminToken, signToken, adminUrl, signUrl, expiresAt, shareText }`（若设口令，`shareText` **不含明文口令**，仅提示“打开后需输入查看口令，口令将单独发给您”） |
| `GET /api/manage/:adminToken` | `adminToken` | 无 | 返回合同详情、状态、双方称呼、签字位概况、时间线 `auditEvents`、`originalSha256`、`signedSha256`、`hasPasscode`。**当状态为 `pending_counterparty` 时**，解密 `sign_token_encrypted` 并返回原 `signUrl` 与不含明文口令的 `shareText`（其余终态不返回可签署链接） |
| `POST /api/manage/:adminToken/void` | `adminToken` | 无 | 仅 `pending_counterparty` 可作废；更新为 `voided` 并记审计事件 |
| `GET /api/manage/:adminToken/download` | `adminToken` | 无 | 仅 `completed` 可下载 `signed.pdf`（`Content-Disposition: attachment`） |
| `GET /api/sign/:signToken` | `signToken` | 无 | **始终返回**基础信息：`{ title, status, initiatorName, counterpartyName, expiresAt, requiresPasscode, unlocked }`。**若 `requiresPasscode && !unlocked`，绝不返回 `fields`、`pageCount` 或任何 PDF 预览/下载信息**。解锁后返回 `pageCount`、`fields`、`signedSha256`（已完成时）。 |
| `POST /api/sign/:signToken/unlock` | `signToken`（限流） | `{ passcode }` | 校验 `passcode_hash`；通过后下发该合同专属 HttpOnly Cookie（有效期 4h），记录 `unlocked` 审计事件；失败记录 `unlock_failed` |
| `GET /api/sign/:signToken/document.pdf` | `signToken` + 已解锁 | 无 | 仅 `pending_counterparty` 时可获取待签 PDF 流（若已完成提示下载最终版） |
| `GET /api/sign/:signToken/fields/:fieldId/image` | `signToken` + 已解锁 | 无 | 校验该 `fieldId` 属于当前合同、`role === 'initiator'` 且已有签名图；返回 `image/png`（`Cache-Control: private, no-store`），供房东签前叠加核对发起方真实笔迹 |
| `POST /api/sign/:signToken/submit` | `signToken` + 已解锁 | `{ signatureDataUrl }` | 校验签名 PNG，执行 5.3 原子合成与数字签名，返回 `{ status: 'completed', completedAt, signedSha256, downloadUrl }` |
| `GET /api/sign/:signToken/download` | `signToken` + 已解锁 | 无 | 仅 `completed` 可下载最终 `signed.pdf` |

> **说明（发起方签名预览与特殊 PDF 处理）**：
> - `【设计决策】` **保持 `original.pdf` 干净不可变**：房东在 `/sign/:signToken` 解锁后，前端通过 `GET /api/sign/:signToken/fields/:fieldId/image` 获取发起方签名 PNG，并按归一化坐标叠加显示在对应位置（含日期预览），方便房东亲眼核对对方笔迹后再落笔；最终 `completed` 时统一从 `original.pdf` 合并双方签名与存证页，保证 `original_sha256` 清晰且只有一次数字签名。
> - `【设计决策】` **特殊 PDF 防御处理**（`POST /api/envelopes/prepare`）：
>   1. 检测到带密码/权限加密的 PDF 时，直接返回 `400` 并提示“该 PDF 受密码或权限保护，请先打印或另存为普通 PDF 后再上传”；
>   2. 检测到已包含既有数字签名域（`/Sig`）的 PDF 时，直接返回 `400` 并提示“该 PDF 已包含既有电子签名，再次修改会破坏原签名，请上传未签名的定稿 PDF”；
>   3. 检测到包含未扁平化 AcroForm 表单域时，尝试调用 `form.flatten()` 固化内容后再存为 `original.pdf`；若扁平化失败则返回 `400` 并提示先打印或导出为普通 PDF。

---

## 8. 交互页面与移动端微信 H5 体验（UI & Mobile UX）

采用清晰、克制、纸张质感、高对比度大触控区的视觉风格，共 3 个核心路由页面：

### 8.1 发起向导页 `/`
若服务端开启了 `ADMIN_PASSCODE` 且未解锁，先弹出居中的发起口令验证卡片。验证通过后进入三步向导：
1. **步骤 1：上传合同**
   - 支持拖拽/选择 1 个 PDF 或多张 JPG/PNG 图片；
   - 图片模式支持上移/下移调整页序、删除与继续追加；
   - 明确提示：“内容需已定稿；如为 Word 文件，请先另存为 PDF 再上传”。
2. **步骤 2：摆放签名位置**
   - 可视化分页预览 PDF，工具栏提供「+ 乙方（我的）签名位」「+ 甲方（对方）签名位」按钮，双方角色名称可内联修改；
   - 点击或拖拽移动签名框，拖拉右下角调整大小，每个框支持切换「附带日期」与删除；
   - 支持按页切换，底部列出双方已放置的签名位数量校验（双方均至少 1 个才允许进入下一步）。
3. **步骤 3：我先签字并生成链接**
   - 填写合同标题（默认取上传文件名去后缀）、可选房东 4~6 位查看口令、链接有效期（默认 7 天）；
   - 内嵌流畅手写签字画板（支持清空重写、笔迹平滑）；
   - 点击「确认签字并生成专属链接」后，展示：
     - **房东专属签署链接**（复制链接按钮）；
     - **一键复制微信发送文案**（含合同标题与专属签署链接；若设置了口令，**不拼入明文口令**，仅附提示“打开后需输入查看口令，口令将单独发给您”）；
     - **我的管理链接**（显著提示收藏/保存，用于随时查看进度和下载最终 PDF）。

### 8.2 发起方管理页 `/manage/:adminToken`
- 展示合同状态徽章（待房东签署 / 已完成并锁定 / 已作废 / 已过期）、双方角色与到期时间。
- 待签状态：可再次复制原房东签署链接与不含明文口令的微信文案，或点击「作废合同」（需二次确认）。
- 已完成状态：醒目提供「下载最终合同（PDF）」按钮，并展示 `original_sha256` 与 `signed_sha256` 指纹（带复制按钮）。
- 底部时间线完整展示 `audit_events`（创建、发布、对方查看、解锁、签署、锁定、作废等事件的时间、IP、设备摘要）。

### 8.3 房东签署页 `/sign/:signToken`（手机微信优先）
1. **口令解锁态**（若设置了口令）：干净卡片展示合同标题与发起方称呼，输入 4~6 位口令即可解锁进入。
2. **待签浏览态**：
   - 顶部紧凑标题栏，展示“对方（XX）已签字，请您确认并签字”；
   - 全宽适配手机竖屏平滑滚动浏览 PDF 页面：**发起方已签位置直接叠加显示其真实手写签名图像与日期**供房东核对；房东待签位置以高亮虚线框和“点此签名”标识呈现；
   - 底部固定悬浮操作栏：显示剩余待签处数量（支持多处同步复用同一笔签名），提供「跳到签名处」按钮一键平滑滚动定位到首个签名框，以及主按钮「签字」。
3. **手写签字弹窗**：
   - **移动端微信适配要点**：画板设置 `touch-action: none`、`overscroll-behavior: contain`，彻底禁止拖动笔迹时触发页面滚动或微信下拉露底；
   - 提供「横屏签字」模式（通过 CSS 全屏旋转画布实现，用户无需解锁手机系统自动旋转即可在竖屏手机上获得超大横幅签字体验，导出 PNG 时自动转回正向）；
   - 签名完成后先在合同各签名框中实时预览效果，点击「确认提交签名」弹出**二次确认弹窗**（提示提交后合同将锁定不可修改），确认后提交。
4. **签署完成态**：
   - 展示完成提示、最终文件 SHA-256 指纹与「下载最终合同（PDF）」主按钮；
   - **微信浏览器保存指引**：自动检测 UA 包含 `MicroMessenger`，在下载按钮下方柔和提示“如微信内无法直接保存文件，请点击右上角 `···` 选择「在默认浏览器中打开」后下载”。

---

## 9. 安全与隐私边界（Security & Privacy）

1. **令牌与口令安全**：
   - `adminToken` 与 `signToken` 使用 `crypto.randomBytes(32).toString('base64url')`（256-bit 熵）。`adminToken` 数据库**仅存储单向 SHA-256 哈希**，即使数据库文件泄露也无法拼接管理页链接。`signToken` 数据库同时存储 SHA-256 哈希（用于校验索引）与基于 `${DATA_DIR}/certs/session.key` 派生的 **AES-256-GCM 密文**（仅用于在管理页待签状态下解密返回原签署链接）；若宿主机 `data/` 目录与密钥文件同时泄露，攻击者可还原待签链接，因此需确保 `session.key` 文件权限严格设为 `0600` 并妥善保护 Mac mini 访问权限。
   - `counterpartyPasscode` 始终仅使用 `crypto.scryptSync` 加 16 字节随机盐哈希存储，不保留明文或可逆密文，校验使用 `crypto.timingSafeEqual`。
   - `ADMIN_PASSCODE` 校验同样使用恒定时间比较，Session Cookie 采用服务端随机密钥（持久化于 `${DATA_DIR}/certs/session.key`，权限 `0600`）签名的 HMAC-SHA256，属性设置 `HttpOnly; SameSite=Lax`，在检测到 HTTPS（`PUBLIC_BASE_URL` 以 `https://` 开头或 `X-Forwarded-Proto === 'https'`）时自动附加 `Secure`。
2. **防暴力破解与滥用**：
   - 内置内存滑动窗口速率限制器：同一 IP（基于 `CF-Connecting-IP`）对 `POST /api/admin/verify` 和 `POST /api/sign/:signToken/unlock` 每 15 分钟最多允许 10 次失败尝试，超出返回 `429 Too Many Requests`。
3. **文件上传与下载安全**：
   - 严禁信任客户端扩展名或 MIME 类型：服务端校验真实 **Magic Bytes**（PDF `%PDF-`、PNG `89 50 4E 47`、JPEG `FF D8 FF`）；
   - 文件落盘全部使用服务端生成 UUID 与固定扩展名（杜绝路径穿越）；
   - 严格限制单文件上传体积（默认 `MAX_FILE_SIZE_MB=20`）、单次总上传体积（默认 `MAX_TOTAL_UPLOAD_MB=60`）与总页数（默认 50 页）；
   - 上传 PDF 执行特殊状态防御校验：加密/受权限保护 PDF 与含既有 `/Sig` 数字签名的 PDF 直接以 `400` 拦截并给出中文转换指引；含未扁平化 AcroForm 表单域时尝试 `flatten()` 固化，失败同样以 `400` 友好拦截；
   - 下载接口返回 `X-Content-Type-Options: nosniff`、`Content-Disposition: attachment; filename*=UTF-8''...` 与 `Cache-Control: no-store`；
   - 合同预览接口同样带 `Cache-Control: private, no-store`。
4. **法律与信任声明**：
   - 在签署页、存证页及 README 中均明确说明本系统采用自签名数字证书提供防篡改完整性校验与操作留痕，适合个人租房、内部确认、收据回执等轻量场景，不构成第三方 CA 实名认证或司法机构出证。

---

## 10. 部署与开源交付（Deployment & Open-Source Workflow）

### 10.1 Mac mini + Cloudflare Tunnel 部署指南（随 README 提供）
1. 安装 Node.js `>= 22.5`，克隆仓库并执行 `npm ci && npm run build`。
2. 复制 `.env.example` 为 `.env`，重点配置：
   - `PUBLIC_BASE_URL=https://sign.你的域名.com`
   - `ADMIN_PASSCODE=你的强口令`
   - `DATA_DIR=./data`
3. 使用 macOS `launchd`（`~/Library/LaunchAgents/com.handsign.server.plist`）配置开机自启与异常自动重启（README 附可直接替换路径的完整 plist 模板）。
4. Cloudflare Zero Trust Tunnel 添加 Public Hostname 指向 `http://localhost:3000`。

### 10.2 开源流程规范
遵循用户已确认的全局开发与开源工作流规则：
1. 本设计文档获批后，撰写实现计划并按计划在本地初始化 Git 仓库、在用户 GitHub 账号下创建公开仓库 `pacemankun/hand_sign`。
2. 确保 `.gitignore` 严格忽略 `node_modules/`、`data/`、`.env`、`dist/`、`*.p12`、`*.key` 等运行期敏感或产物文件。
3. 完成全部开发、单元测试、端到端验证及真实浏览器检查（含移动端视口模拟）后，再统一提交并推送至 `pacemankun/hand_sign` 公开仓库开源保存（附中文 `README.md` 与 `MIT LICENSE`）。

---

## 11. 留给实现者决定的部分（Left to the Builder）

以下细节不改变产品行为，实现阶段由工程师自主选择最优实践：
- 具体 UI 配色变量、图标库（如 `lucide-react`）与组件文件拆分方式（保持纸张清爽质感、中文阅读舒适、移动端触控区域 >= 44px）。
- Canvas 手写笔迹平滑算法（如二次贝塞尔插值 + 根据速度微调线宽）及导出 PNG 背景透明/裁边策略。
- 自动化测试框架选择（如 Node 原生 `node:test` 或 `vitest`）。
- 存证页具体排版样式与表格布局。
- 后端日志格式（清晰可读的结构化控制台日志即可，**禁止打印明文 `adminToken`、`signToken`、`passcode` 或签名 Base64**）。
