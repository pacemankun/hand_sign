# HandSign · 自托管精简版在线电子双签系统

专为**内容已定稿、只差签字**的各类异地签署场景打造（如合作协议、确认函、交接单、收据等）。  
发起方上传 PDF 或多张合同照片、摆放签名位并先完成手写签名后，生成一个专属链接发到微信；对方**免注册、免登录**，手机点开即可核对合同并完成横屏手写签字。双方签完后系统自动锁定合同，合成双方签名、附带《电子签署存证记录》页并写入标准 PDF 数字签名（防篡改），双方均可下载保存同一份最终 PDF。

## 核心特性

- **零门槛双签体验**：发起方先签并生成专属链接与微信发送文案；对方打开即签，支持可选 4~6 位查看口令（微信文案绝不含明文口令）。
- **微信与移动端优化**：手写签字画板禁止拖动穿透滚动，支持竖屏下**一键模拟横屏大屏签字**（自动转回正向）；微信内下载完成后提供右上角浏览器打开指引；`pdfjs-dist` worker 完全本地自托管，不依赖外网 CDN。
- **支持 PDF 与多图合同**：多张 JPG/PNG 图片在浏览器端先做 EXIF 方向纠偏与长边压缩（≤ 2400px），再由服务端按顺序拼成标准 A4 PDF；自动拦截加密/受权限保护及含既有 `/Sig` 数字签名的 PDF。
- **精确坐标与防篡改存证**：完整处理 PDF `/CropBox` 与 `0°/90°/180°/270°` `/Rotate` 旋转映射；末尾自动附加中文《电子签署存证记录》页（无可用中文字体时优雅降级英文），并使用 `node-forge` 自动生成的本地 RSA-2048 自签名 PKCS#12 证书写入标准 PDF 数字签名。
- **零原生编译依赖**：数据库使用 Node.js 内置 `node:sqlite`（`DatabaseSync`），跨 Apple Silicon macOS 与 Linux 开箱即用；生产模式单端口同时托管 API 与前端静态页面，与 **Mac mini + Cloudflare Tunnel** 天然契合。
- **并发安全与隐私保护**：256-bit 随机令牌（管理令牌仅存单向 SHA-256 哈希；签署令牌存哈希 + AES-256-GCM 密文以便管理页重新复制原链接）、口令 `scrypt` 加盐哈希、15 分钟 10 次失败限流、进程内互斥锁 + SQLite 原子条件更新防双击覆盖，并适配 `CF-Connecting-IP` 记录真实访客 IP。

## 环境要求

- **Node.js `>= 22.5`**（需内置 `node:sqlite`）
- npm

## 快速开始（本地开发）

```bash
git clone https://github.com/pacemankun/hand_sign.git
cd hand_sign
npm install
cp .env.example .env
# 开发模式（前端 Vite :5173 代理 /api 到后端 :3000）
npm run dev
```

## 生产构建与单端口运行

```bash
npm ci
npm run build
cp .env.example .env
# 编辑 .env，公网部署强烈建议填写 PUBLIC_BASE_URL 与强口令 ADMIN_PASSCODE
npm start
```

生产模式下，单一 Node 进程默认监听 `http://localhost:3000`，同时提供 `/api/*`、静态资源托管与 `/manage/*`、`/sign/*` SPA 路由回退。

## 环境变量说明（`.env.example`）

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 服务监听端口 |
| `PUBLIC_BASE_URL` | 空（自动推导） | 公网访问域名，如 `https://sign.example.com` |
| `ADMIN_PASSCODE` | 空（不启用） | 发起新合同的全局管理口令（公网部署强烈建议开启） |
| `DATA_DIR` | `./data` | SQLite 数据库、合同文件、签名图与自签名证书根目录 |
| `MAX_FILE_SIZE_MB` | `20` | 单文件上传大小上限（MB） |
| `MAX_TOTAL_UPLOAD_MB` | `60` | 单次上传请求总大小上限（MB） |
| `MAX_PAGES` | `50` | 合同最大页数上限 |
| `DEFAULT_EXPIRE_DAYS` | `7` | 默认签署链接有效期（天） |
| `CJK_FONT_PATH` | 空（自动探测） | 自定义存证页中文字体绝对路径（TTF/OTF） |

## Mac mini + Cloudflare Tunnel 24/7 部署指南

1. **配置 `.env`**：
   ```env
   PORT=3000
   PUBLIC_BASE_URL=https://sign.你的域名.com
   ADMIN_PASSCODE=请替换为你的强口令
   DATA_DIR=./data
   ```

2. **使用 macOS `launchd` 开机自启与自动重启**：
   创建 `~/Library/LaunchAgents/com.handsign.server.plist`（将路径替换为你的实际安装路径与 `node` 路径）：
   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>Label</key>
     <string>com.handsign.server</string>
     <key>WorkingDirectory</key>
     <string>/Users/你的用户名/hand_sign</string>
     <key>ProgramArguments</key>
     <array>
       <string>/opt/homebrew/bin/node</string>
       <string>server/dist/index.js</string>
     </array>
     <key>RunAtLoad</key>
     <true/>
     <key>KeepAlive</key>
     <true/>
     <key>StandardOutPath</key>
     <string>/Users/你的用户名/hand_sign/data/stdout.log</string>
     <key>StandardErrorPath</key>
     <string>/Users/你的用户名/hand_sign/data/stderr.log</string>
   </dict>
   </plist>
   ```
   加载服务：
   ```bash
   mkdir -p data
   launchctl load ~/Library/LaunchAgents/com.handsign.server.plist
   ```

3. **配置 Cloudflare Zero Trust Tunnel**：
   在 Cloudflare Zero Trust → Networks → Tunnels 中添加一条 Public Hostname：
   - Hostname：`sign.你的域名.com`
   - Service：`HTTP` → `localhost:3000`

   无需额外反向代理，服务会自动识别 `CF-Connecting-IP` 与 `X-Forwarded-Proto`。

## 运行测试

```bash
npm run typecheck
npm test
npm run build
```

## 安全与法律边界声明

- **安全提醒**：
  - 通过公网 Tunnel 暴露时，请务必配置强口令 `ADMIN_PASSCODE`，避免陌生人滥用磁盘空间。
  - `data/` 目录保存数据库、合同文件与 `certs/session.key`、`certs/signing.p12`（权限 `0600`），请定期备份并妥善保护宿主机访问权限。
- **法律边界**：本系统采用本地自签名 X.509 数字证书提供**技术防篡改校验与签署操作留痕**，适合各类日常协议、确认函、收据回执等轻量场景，**不等同于第三方权威 CA 实名认证、可信时间戳或司法区块链出证**。如需强司法存证效力，请使用持牌第三方电子合同平台。

## 开源许可

[MIT License](./LICENSE)
