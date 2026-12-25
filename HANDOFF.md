# HANDOFF.md — HandSign 项目交接文档

> 最后更新：2026-12-25  
> 说明：本文档面向新会话或接手维护的工程师，汇总当前架构、关键决策、生产部署现状、运维命令与已知待办。**公开仓库严禁写入任何明文口令、私钥、Token 或内网地址**；实际配置与密钥仅存于服务器本地 `.env` 与 `data/certs/` 目录。

---

## 1. 项目定位与现状

- **项目名称**：`hand_sign`（精简版自托管在线电子双签系统，适用于各类内容已定稿、只差签字的协议、确认函、交接单、收据等通用场景）
- **GitHub 公开仓库**：`https://github.com/pacemankun/hand_sign`（`main` 分支）
- **线上公网地址**：`https://sign.kunpilot.com`（已开启全局 `ADMIN_PASSCODE` 发起口令保护；对方凭专属签署链接免登录直接签署）
- **关联文档**：
  - 使用与部署说明：[README.md](./README.md)
  - 架构设计规格：[docs/superpowers/specs/2026-12-24-hand-sign-design.md](./docs/superpowers/specs/2026-12-24-hand-sign-design.md)
  - 实现计划：[docs/superpowers/plans/2026-12-24-hand-sign.md](./docs/superpowers/plans/2026-12-24-hand-sign.md)
- **当前状态**：已完成首版开发、全量单元测试/集成测试（32/32 通过）、真实浏览器端到端验证（桌面端发起 + `390×844` 手机端解锁签字 + 管理页核验）、独立代码审查修复、文案通用化改造及标签页图标（`favicon.svg`），已在家庭 24 小时 Mac mini 上线并完成真实重启无人值守自动恢复实测。

---

## 2. 代码结构与技术栈

采用 **npm workspaces**（全部 package 均使用 ESM `"type": "module"`）：

```text
hand_sign/
├── shared/          # @hand-sign/shared：前后端共享状态枚举、DTO 类型与校验常量
├── server/          # @hand-sign/server：Hono API、node:sqlite、PDF 合成与 P12 数字签名、单端口静态托管
│   ├── src/
│   │   ├── config.ts                  # 读取 .env 并锚定相对 DATA_DIR
│   │   ├── db.ts                      # node:sqlite 初始化、WAL 模式、24h 过期草稿清理
│   │   ├── crypto.ts                  # SHA-256、scrypt、AES-256-GCM、HMAC Cookie、node-forge 自签名 P12
│   │   ├── rate-limit.ts              # 内存滑动窗口限流器（15 分钟 10 次失败）
│   │   ├── http-utils.ts              # 真实 IP（CF-Connecting-IP → XFF → socket）、shareText、时区格式化
│   │   ├── pdf/
│   │   │   ├── coords.ts              # CropBox 与 0/90/180/270° /Rotate 精确坐标映射
│   │   │   ├── validate.ts            # Magic Bytes、加密/既有 /Sig 拦截、AcroForm flatten()、多图拼 A4 PDF
│   │   │   ├── font.ts                # 中文字体探测（.ttf/.otf 优先于 .ttc）
│   │   │   └── finalize.ts            # 双方签名合成 + 存证页 + PAdES/P12 数字签名
│   │   ├── services/envelope-service.ts
│   │   ├── routes/{admin,envelopes,manage,sign}.ts
│   │   ├── app.ts                     # 路由装配、bodyLimit 中间件、安全头、生产态静态托管与 SPA fallback
│   │   └── index.ts                   # 入口与定时清理任务
│   └── tests/                         # node:test + tsx（5 个测试文件，32 用例）
├── client/          # @hand-sign/client：React 19 + Vite 7 + Tailwind CSS v4 + pdfjs-dist
│   ├── public/
│   │   └── favicon.svg                # 墨绿「签」字浏览器标签页图标
│   └── src/
│       ├── lib/{api,pdf-viewer,image-preprocess,format}.ts
│       ├── components/{SignaturePad,PdfPageOverlay,StatusBadge,Modal}.tsx
│       └── pages/{CreateWizardPage,ManageEnvelopePage,SignEnvelopePage}.tsx
├── data/            # 运行期 SQLite 数据库、PDF 文件、签名图、证书与日志（已 .gitignore）
├── .env.example     # 环境变量模板
├── README.md
└── HANDOFF.md
```

**核心依赖要求**：
- Node.js `>= 22.5`（使用内置 `node:sqlite` 的 `DatabaseSync`，**零 C++ 原生编译依赖**）
- 不引入 `sharp`：多张合同照片的 EXIF 方向纠偏与压缩（长边 `≤ 2400px`）在**浏览器端上传前完成**
- `pdfjs-dist` worker 通过 Vite `?url` **完全本地自托管**，禁止引用外网 CDN

---

## 3. 关键架构决策与防坑备忘

1. **构建顺序**：`server` 与 `client` 均依赖 `@hand-sign/shared` 的编译产物（`shared/dist`），改动 `shared/src/index.ts` 后务必先跑 `npm run build --workspace=shared`（根命令 `npm run build` / `npm run typecheck` 已自动串联）。
2. **ESM 相对导入**：`server/tsconfig.json` 采用 `NodeNext`，所有 `server/src/` 内部相对导入必须显式带 `.js` 后缀。
3. **PDF 数字签名兼容性**：
   - `pdf-lib` 保存带签名占位符的 PDF 时**必须**传 `{ useObjectStreams: false }` 以兼容 `@signpdf/*`；
   - 首次启动用 `node-forge` 自动生成 RSA-2048 自签名 X.509 PKCS#12 证书时显式指定 `{ algorithm: '3des' }`，避开 OpenSSL 3/4 默认加密算法与 `node-forge` 解析器的兼容问题；
   - 存证页字体优先探测独立 `.ttf`/`.otf` 并逐个尝试嵌入；全部失败时优雅降级为英文标签，绝不中断签署流程。
4. **令牌与口令安全模型**：
   - `adminToken`：仅存单向 SHA-256 哈希；
   - `signToken`：存 SHA-256 哈希（校验索引）+ 基于 `data/certs/session.key` 派生的 AES-256-GCM 密文（供管理页待签状态解密重复制原链接；终态不再返回）；
   - `counterpartyPasscode`（单份合同可选 4~6 位查看口令）：仅存 `scrypt` + 随机盐哈希，一键复制的微信文案 `shareText` **绝不包含明文口令**；
   - 未通过口令解锁时，`GET /api/sign/:signToken` 不返回 `pageCount`/`fields`，`/document.pdf`、`/fields/:fieldId/image`、`/submit`、`/download` 全部拦截返回 `403`。
5. **并发防重与防滥用**：
   - 对方提交签署采用进程内 `envelope_id` 互斥锁（`tail` 指针正确释放，无内存泄漏）+ 生成临时文件 → SQLite 事务条件更新 `WHERE status = 'pending_counterparty'` → 原子重命名；
   - `app.ts` 配置 `hono/body-limit` 中间件（上传 `maxTotalUploadMb + 2` MB、发布/提交 `4MB`、口令校验 `64KB`）；
   - `config.ts` 按 `cwd/.env` → 仓库根目录 `.env` 顺序加载，并将相对 `DATA_DIR` 锚定到配置所在目录，确保无论从根目录还是子目录启动都读取同一份 `.env` 与 `data/`。
6. **移动端与微信适配**：
   - `SignaturePad` 对 `resize` 做尺寸变化阈值保护并保存快照，内联模式退出横屏签字稳定回显，避免移动端地址栏收起或横竖屏切换丢失笔迹；
   - 保留 `viewport` 默认双指缩放能力（画板防滚动仅靠 `.sign-canvas { touch-action: none }` 保障）；
   - 检测 `MicroMessenger` UA 后在完成页展示“点击右上角在默认浏览器中打开下载”指引。
7. **法律边界**：本系统采用本地自签名 X.509 证书提供技术防篡改校验与操作留痕，不等同于第三方权威 CA 实名认证或司法区块链存证。

---

## 4. 生产部署架构（Mac mini 自托管）

采用「**系统级基础设施 + 用户级业务应用**」清晰分层，与同机其他服务物理隔离：

- **断电来电全自动恢复闭环**：
  - 硬件电源：`pmset autorestart = 1`（来电自动开机）；
  - 系统自动登录：已开启 `autoLoginUser`（FileVault 关闭，重启不卡磁盘解锁）；
  - 通电重启后：系统级服务先起 → 自动登录桌面 → GUI 代理与所有用户级业务服务自动拉起。
- **系统级基础设施（`/Library/LaunchDaemons/`）**：
  - 全机公共一对多 Cloudflare Tunnel 网关（`com.cloudflare.cloudflared.plist`，`/opt/homebrew/bin/cloudflared`，独立 Token 文件托管于系统目录，不由任何单个业务项目私管）；
  - 远程桌面守护（`UURemote`）。
- **用户级业务应用（`~/Library/LaunchAgents/`，免 `sudo` 管理）**：
  - HandSign 守护项：`~/Library/LaunchAgents/com.handsign.server.plist`
  - 运行路径：全局 `/opt/homebrew/bin/node server/dist/index.js`（已彻底脱离其他项目私有 runtime 目录）
  - 部署目录：`/Users/liukun/hand_sign`
  - 监听端口：`3100`
  - 日志文件：`/Users/liukun/hand_sign/data/stdout.log` 与 `stderr.log`
- **Cloudflare Tunnel 路由**：
  - 全机公共 Tunnel（云端名称：**`mac-mini`**，状态 `healthy`）将 `sign.kunpilot.com` 转发至 `http://127.0.0.1:3100`；
  - `sign.kunpilot.com` **不套 Cloudflare Access**，以保证外部签署人微信点开 `/sign/:token` 零门槛访问；发起入口 `/` 由后端 `.env` 的 `ADMIN_PASSCODE` 保护。
- **机密与数据位置（均未入库）**：
  - 环境变量：服务器本地 `/Users/liukun/hand_sign/.env`（权限 `0600`，含 `PORT`、`PUBLIC_BASE_URL`、`ADMIN_PASSCODE`、`DATA_DIR` 等）
  - 数据与私钥：`/Users/liukun/hand_sign/data/`（`hand_sign.db`、`envelopes/`、`certs/signing.p12`、`certs/signing.pass`、`certs/session.key`），建议定期备份。
  - 若需查看或重置线上 `ADMIN_PASSCODE`，直接在服务器查看或修改 `/Users/liukun/hand_sign/.env` 并重启服务即可（**无需重新 `npm run build`**）。

---

## 5. 常用开发、验证与运维命令

### 本地开发与验证
```bash
npm install
npm run dev        # 前端 :5173 代理 /api 到后端 :3000
npm run typecheck  # 构建 shared 并校验全部 workspace
npm test           # 运行 server/tests/*.test.ts（32 用例）
npm run build      # 生产构建 shared + server + client
```

### 线上发布与更新（在 Mac mini 上执行）
```bash
cd /Users/liukun/hand_sign
git pull --ff-only && npm ci && npm run build
launchctl kickstart -k gui/$(id -u)/com.handsign.server
```

### 线上状态与日志排查
```bash
# 查看监听端口
lsof -nP -iTCP:3100 -sTCP:LISTEN

# 查看运行日志
tail -n 50 /Users/liukun/hand_sign/data/stdout.log /Users/liukun/hand_sign/data/stderr.log

# 核验公网健康状态
curl -sS https://sign.kunpilot.com/api/config
```

### 仓库推送备注
本机若默认 SSH 私钥带交互式密码，可使用已登录的 `gh` HTTPS 凭据推送：
```bash
git -c credential.helper='!gh auth git-credential' push origin main
```

---

## 6. 已知暂缓优化项（Deferred Minors）与后续方向

以下为代码审查中记账、不影响当前核心使用的次要优化项，后续有空闲时可按需迭代：

1. `PdfPageOverlay` 外层 `overflow-hidden` 在签名框贴近页顶/页底时可能裁切悬浮工具栏或日期预览（可将裁切仅限 canvas 容器，或贴顶时翻转工具栏到框下方）。
2. `server/src/app.ts` 与 `client/src/App.tsx` 中 `decodeURIComponent` 未包 `try/catch`，畸形编码 URL 可能抛 `URIError`。
3. 损坏图片解码异常可能返回 `500` 而非 `400`；`pdfDoc.getForm()` 解析异常时当前静默跳过。
4. 自签名 X.509 证书随机序列号未清零最高位以严格保证 ASN.1 正整数（RFC 5280 §4.1.2.2）。
5. 30~50 页超大合同在手机微信 WebView 下一次性渲染全部 canvas 可能增加内存压力（后续可改为 `IntersectionObserver` 懒渲染）。
6. `envelope-service.ts` 在 SQLite `COMMIT` 后再执行 `fs.renameSync`，极端崩溃场景存在极小不一致窗口（可挪至 `changes === 1` 确认后、`COMMIT` 之前）。

**后续可选功能扩展**：
- 若未来改为完全免 `ADMIN_PASSCODE` 对公网开放使用，建议先补充总磁盘配额限制与已完成/过期合同定期清理机制。
- 如需更高法律效力，可在现有签名层基础上对接持牌第三方 CA 实名认证与可信时间戳服务。
