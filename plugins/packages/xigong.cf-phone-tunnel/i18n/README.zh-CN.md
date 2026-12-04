# CF 手机隧道

用 **Cloudflare 免费隧道**把 Breezell 的「手机端控制」端口（默认 `7421`）暴露到公网，让手机在 4G/5G、公司 Wi-Fi 等任何网络下都能连回这台电脑。不需要公网 IP，也不需要配置路由器端口映射。

## 工作原理

```text
手机 App ──HTTPS/WSS──▶ Cloudflare 边缘 ──隧道──▶ cloudflared（本机）──▶ 127.0.0.1:7421（手机端控制）
```

- 手机端控制服务提供 `GET /healthz`（返回 `ok`）和 WebSocket `/host`，全程使用 **Breezell 账号 Token 鉴权**（不按来源 IP 放行），通过隧道暴露不会绕过登录校验。
- **设置 → 手机 → 外部地址** 原生支持 `https://phone.example.com` 或 `https://xxx.trycloudflare.com` 这类隧道地址，填好后会自动写入配对二维码。

## 两种模式

| 模式 | 费用 | 公网地址 | 外部地址要填几次 |
| --- | --- | --- | --- |
| `quick` 快速隧道（默认） | 免费，免账号 | 每次启动随机生成 `https://*.trycloudflare.com` | 每次启动后粘贴一次 |
| `named` 固定域名 | 免费（需要 Cloudflare 账号与托管域名） | 固定，例如 `https://phone.example.com` | 只需填一次 |

## 快速开始

1. 先在 **设置 → 手机** 中开启「允许手机连接」。
2. 在 **Breezell Console → 插件** 点击「打开」，或点击左侧插件栏、活动栏云朵图标、右下角状态栏 **`CF 隧道`** 打开插件页面。
3. 点击 **启动隧道**。如果系统 `PATH` 中没有安装 `cloudflared`，插件会在征得您确认后，从 Cloudflare 官方 GitHub Releases 下载并强制校验 **SHA-256**。
4. 连通后复制公网地址，点 **手机设置**，粘贴到「外部地址」并保存，手机重新扫码即可。

### 一键配置固定域名（命名隧道）

快速隧道可能遇到 Cloudflare 的 429 限流，且每次重启地址都会变化；固定域名连接更快（通常 1 秒左右连通）且地址永久不变：

1. 在 Cloudflare 控制台创建一个 API Token，授予以下权限：
   - `Account · Cloudflare Tunnel · Edit`
   - `Zone · DNS · Edit`
   - `Zone · Zone · Read`
2. 打开插件页面的 **固定域名** 分页，点击 **输入 API Token**（或 **从本地文件导入**，支持纯文本与 Windows `.dpapi` 文件）。
3. 选择域名、填写子域名（如 `breezell`），点击 **一键配置固定域名并启动**。

一键配置会自动完成：

1. 创建或复用远程管理隧道 `breezell-phone-<计算机名>`；
2. 写入转发规则 `<主机名> → http://127.0.0.1:<端口>`，其余路径返回 404；
3. 新增已代理 CNAME `<主机名> → <隧道ID>.cfargotunnel.com`（若子域名已被其他记录占用，**拒绝覆盖并报错**）；
4. 将隧道运行 Token 存入编辑器加密存储并启动 `cloudflared tunnel run`；
5. 随时可点击 **撤销** 删除本插件创建的 DNS 记录和隧道。

也支持通过命令 **「CF 手机隧道: 设置命名隧道 Token」** 手动填入在 Cloudflare Zero Trust 中创建的隧道 Token。

## 主要功能

- **独立可视化页面**：实时连接示意图、状态呼吸灯、公网地址栏、5 个实时状态卡片（边缘连接数、协议、公网自检、连通耗时、运行时长）、三步域名向导、开关化设置页与终端风格着色日志。
- **自动跟随显示语言**：跟随 Breezell 语言设置自动切换中文 / 英文界面。
- **官方下载与 SHA-256 强校验**：优先复用自定义路径或系统 `PATH` 中的 `cloudflared`；自动下载时仅获取 Cloudflare 官方 GitHub Release 资产，并比对官方发布的 SHA-256 校验和后才允许运行。
- **稳定连接机制**：意外退出自动退避重连；429 限流至少等待 30 秒；`auto` 协议 45 秒连不上自动回退 `http2`（适配封禁 UDP 的网络）；后台使用公共 DNS 做 `/healthz` 公网自检。
- **多窗口协调**：多个 Breezell 窗口共享同一个 `cloudflared` 进程，状态同步显示并支持跨窗口停止/重启；异常退出残留的进程会在下次启动时自动清理。
- **可选 AI 工具（`cf_tunnel`）**：授权后可让 Breezell AI 查询状态或启动/停止/重启隧道。

## 权限、数据与安全说明

- **声明的权限（`agent.tools`）**：仅用于注册 `cf_tunnel` 工具（`status` / `start` / `stop` / `restart`），供 Breezell AI 按您的要求查看和控制隧道。即使拒绝此权限，插件的全部页面和隧道功能也完全不受影响。
- **凭据仅存本机**：Cloudflare API Token 和命名隧道运行 Token 仅保存在编辑器的加密 `SecretStorage` 中，不写入配置文件、不输出到日志、不发送到任何第三方服务器。
- **网络连接说明**：插件仅在以下场景发起网络请求：
  - `api.cloudflare.com`（仅在您配置、验证或撤销固定域名时）；
  - `api.github.com` / `github.com/cloudflare/cloudflared`（仅在您确认下载或更新 `cloudflared` 时）；
  - 您自己的隧道公网 `/healthz` 地址（用于后台连通性自检）。
- **本地存储**：插件管理的 `cloudflared` 副本与多窗口锁文件 `tunnel.json` 仅存放在扩展自己的 `globalStorageUri` 目录内。

## 设置项

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `cfPhoneTunnel.mode` | `quick` | `quick`（快速隧道）或 `named`（固定域名） |
| `cfPhoneTunnel.localPort` | `7421` | 与「设置 → 手机」一致的本机端口 |
| `cfPhoneTunnel.namedHostname` | `""` | 命名隧道公网主机名 |
| `cfPhoneTunnel.autoStart` | `false` | 打开 Breezell 后自动启动隧道 |
| `cfPhoneTunnel.autoRestart` | `true` | 意外退出时自动重连 |
| `cfPhoneTunnel.protocol` | `auto` | `auto`（QUIC 优先，失败退回 `http2`）、`quic` 或 `http2` |
| `cfPhoneTunnel.copyOnReady` | `true` | 连通后自动复制公网地址 |
| `cfPhoneTunnel.cloudflaredPath` | `""` | 自定义 `cloudflared` 可执行文件路径 |
| `cfPhoneTunnel.downloadMirrors` | `[""]` | 可选 HTTPS 镜像前缀列表（`""` 为直连 GitHub；无论是否用镜像，下载文件均强制校验官方 Release 的 SHA-256） |
| `cfPhoneTunnel.apiKeyFile` | `""` | 可选本地 Token 文件路径（支持纯文本或 Windows `.dpapi`） |
| `cfPhoneTunnel.checkFallbackIps` | 4 个 CF 节点 IP | 直连域名分配 IP 被重置时用于验证 `/healthz` 的备用节点 |
| `cfPhoneTunnel.extraArgs` | `[]` | 追加给 `cloudflared tunnel` 的额外参数 |

## 已知限制

- 当前 Breezell 插件 API（`apiVersion: 1`）不提供写入「设置 → 手机 → 外部地址」的接口，因此快速隧道每次换地址后需要手动粘贴一次；使用「固定域名」模式可一劳永逸。

## 从源码构建

需要 Node.js 18 及以上版本：

```bash
npm install
npm run validate
npm run package:open
```

打包产物 `xigong.cf-phone-tunnel-<版本>.vsix` 包含编译输出、完整源码与 source map。

## 许可证

[MIT](../LICENSE)
