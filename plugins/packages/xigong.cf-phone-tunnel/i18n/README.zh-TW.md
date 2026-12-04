# CF 手機隧道

使用 **Cloudflare 免費隧道**將 Breezell 的「手機端控制」連接埠（預設 `7421`）公開到網際網路，讓手機在 4G/5G、公司 Wi-Fi 等任何網路下都能連回這台電腦。無需公網 IP，也無需設定路由器連接埠轉發。

## 工作原理

```text
手機 App ──HTTPS/WSS──▶ Cloudflare 邊緣 ──隧道──▶ cloudflared（本機）──▶ 127.0.0.1:7421（手機端控制）
```

- 手機端控制服務提供 `GET /healthz`（回傳 `ok`）與 WebSocket `/host`，全程使用 **Breezell 帳號 Token 驗證**（不依來源 IP 放行），透過隧道暴露不會繞過登入驗證。
- **設定 → 手機 → 外部位址** 原生支援 `https://phone.example.com` 或 `https://xxx.trycloudflare.com` 等隧道位址，填寫後會自動寫入配對 QR Code。

## 兩種模式

| 模式 | 費用 | 公網位址 | 外部位址要填幾次 |
| --- | --- | --- | --- |
| `quick` 快速隧道（預設） | 免費，免帳號 | 每次啟動隨機產生 `https://*.trycloudflare.com` | 每次啟動後貼上一次 |
| `named` 固定網域 | 免費（需 Cloudflare 帳號與託管網域） | 固定，例如 `https://phone.example.com` | 只需填寫一次 |

## 快速開始

1. 先在 **設定 → 手機** 開啟「允許手機連線」。
2. 在 **Breezell Console → 外掛** 點擊「開啟」，或點擊左側外掛欄、活動欄雲朵圖示、右下角狀態列 **`CF 隧道`** 開啟外掛頁面。
3. 點擊 **啟動隧道**。若系統 `PATH` 尚未安裝 `cloudflared`，外掛會在取得您確認後，從 Cloudflare 官方 GitHub Releases 下載並強制驗證 **SHA-256**。
4. 連通後複製公網位址，點擊 **手機設定**，貼上到「外部位址」並儲存，手機重新掃碼即可。

### 一鍵配置固定網域（命名隧道）

1. 在 Cloudflare 控制台建立 API Token，授予 `Account · Cloudflare Tunnel · Edit`、`Zone · DNS · Edit` 與 `Zone · Zone · Read` 權限。
2. 開啟外掛頁面的 **固定網域** 分頁，點擊 **輸入 API Token**（或 **從本機檔案匯入**，支援純文字與 Windows `.dpapi` 檔案）。
3. 選擇網域、填寫子網域（例如 `breezell`），點擊 **一鍵配置固定網域並啟動**。

外掛會自動建立或複用 `breezell-phone-<電腦名稱>` 隧道、寫入轉發規則並新增代理 CNAME（若已有其他記錄則**拒絕覆蓋**）。您可隨時點擊 **撤銷** 刪除對應隧道與 DNS 記錄。

## 權限、資料與安全說明

- **聲明權限（`agent.tools`）**：僅用於註冊 `cf_tunnel` AI 工具（`status` / `start` / `stop` / `restart`）。即使拒絕授權，外掛的所有介面與隧道功能仍完全正常運作。
- **憑證只存本機**：Cloudflare API Token 與命名隧道運行 Token 僅儲存於編輯器加密的 `SecretStorage`，絕不寫入設定檔、日誌或傳送給第三方。
- **官方 SHA-256 驗證**：下載 `cloudflared` 時會先向 `api.github.com/repos/cloudflare/cloudflared/releases/latest` 查詢官方發布資訊，並嚴格比對下載檔案的 SHA-256。

## 從原始碼建置

需要 Node.js 18 以上版本：

```bash
npm install
npm run validate
npm run package:open
```

## 授權條款

MIT License
