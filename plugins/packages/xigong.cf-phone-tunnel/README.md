# CF Phone Tunnel

Expose Breezell's built-in **Phone Control** port (default `7421`) to the internet using a free **Cloudflare Tunnel**, so your phone can connect back to your computer from mobile data, office Wi-Fi, or any other network — with no public IP and no router port forwarding.

## How it works

```text
Phone App ──HTTPS/WSS──▶ Cloudflare Edge ──Tunnel──▶ cloudflared (local) ──▶ 127.0.0.1:7421 (Phone Bridge)
```

- Breezell's phone bridge serves `GET /healthz` (`ok`) and accepts phone connections over WebSocket `/host`, authenticated with your **Breezell account token** (never by IP allowlist). Exposing the port through a tunnel never bypasses login.
- **Settings › Phone › External address** natively accepts tunnel URLs (such as `https://phone.example.com` or `https://xxx.trycloudflare.com`) and embeds them into the pairing QR code.

## Two modes

| Mode | Cost | Public URL | Times you paste External address |
| --- | --- | --- | --- |
| `quick` Quick Tunnel (default) | Free, no account needed | Random `https://*.trycloudflare.com` on each start | Once per start |
| `named` Fixed Domain | Free (requires a Cloudflare account and domain) | Fixed, e.g. `https://phone.example.com` | Once only |

## Getting started

1. Turn on **Allow phone connection** in **Settings › Phone**.
2. Open **CF Phone Tunnel** from **Box › Plugins**, the sidebar under **Plugins**, the activity bar cloud icon, or the status bar (`CF Tunnel`).
3. Click **Start Tunnel**. If `cloudflared` is not already installed on your `PATH`, the plugin asks for your confirmation before downloading the official binary from Cloudflare's GitHub Releases (verified with SHA-256).
4. Once connected, copy the public URL, open **Settings › Phone › External address**, paste it, save, and rescan the QR code on your phone.

### One-click Fixed Domain (Named Tunnel)

Quick tunnels can occasionally hit Cloudflare's `trycloudflare.com` rate limit (`429`) and change URL on every restart. For an instant, permanent URL:

1. Create a Cloudflare API Token with:
   - `Account · Cloudflare Tunnel · Edit`
   - `Zone · DNS · Edit`
   - `Zone · Zone · Read`
2. Open the **Fixed Domain** tab in the plugin page, click **Enter API Token** (or **Import Local File** for a plain-text or Windows `.dpapi` token file).
3. Pick your domain, enter a subdomain (e.g. `breezell`), and click **Configure Fixed Domain & Start**.

What one-click setup does:

1. Creates or reuses a remotely managed tunnel named `breezell-phone-<hostname>`.
2. Writes ingress routing `<hostname> → http://127.0.0.1:<port>` (and `http_status:404` catch-all).
3. Adds a proxied CNAME `<hostname> → <tunnel-id>.cfargotunnel.com` — **refuses to overwrite** if another DNS record already exists for that subdomain.
4. Saves the tunnel run token into editor `SecretStorage` and starts `cloudflared tunnel run`.
5. You can click **Teardown** at any time to delete the plugin-managed DNS record and tunnel.

You can also bring your own manually created tunnel token via the command **CF Phone Tunnel: Set Named Tunnel Token**.

## Features

- **Dedicated visual page**: live connection topology, status badges, public URL bar, 5 metric cards (edge connections, protocol, public `/healthz` check, connect time, live uptime), 3-step domain wizard, toggle settings, and color-coded logs.
- **Bilingual interface**: follows Breezell's display language (`en`, `zh-CN`, `zh-TW`).
- **Verified `cloudflared` management**: uses your custom path or system `PATH` first; when downloading from `github.com/cloudflare/cloudflared`, fetches the official release metadata and verifies the file's **SHA-256 digest** before running it.
- **Resilient networking**: automatic reconnect with exponential backoff, minimum 30s backoff on `trycloudflare` 429 rate limits, automatic QUIC → `http2` fallback after 45s on UDP-restricted networks, and background public `/healthz` verification using public DNS.
- **Multi-window coordination**: only one `cloudflared` process runs across open Breezell windows; other windows mirror status and can forward stop/restart requests; orphaned processes from crashes are cleaned up on next start.
- **Optional AI tool (`cf_tunnel`)**: lets Breezell AI check tunnel status or start/stop/restart the tunnel.

## Permissions, data & security

- **Declared permission (`agent.tools`)**: used solely to register the `cf_tunnel` tool (`status` / `start` / `stop` / `restart`) so Breezell AI can manage the tunnel when you grant permission. Refusing this permission leaves the entire UI and tunnel workflow fully functional.
- **Credentials stay local**: your Cloudflare API Token and Named Tunnel run token are stored exclusively in the editor's encrypted `SecretStorage`, never written to settings files, logs, or external servers.
- **Network connections**: the plugin only talks to:
  - `api.cloudflare.com` (only when you configure/verify/teardown a fixed domain),
  - `api.github.com` / `github.com/cloudflare/cloudflared` (only when you confirm downloading/updating `cloudflared`),
  - your own tunnel's `/healthz` endpoint (for background reachability verification).
- **Local storage**: stores the downloaded `cloudflared` binary (if managed by the plugin) and single-instance lock file `tunnel.json` inside the extension's own `globalStorageUri`.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `cfPhoneTunnel.mode` | `quick` | `quick` or `named` |
| `cfPhoneTunnel.localPort` | `7421` | Local Breezell phone bridge port |
| `cfPhoneTunnel.namedHostname` | `""` | Public hostname for a named tunnel |
| `cfPhoneTunnel.autoStart` | `false` | Start tunnel automatically when Breezell opens |
| `cfPhoneTunnel.autoRestart` | `true` | Automatically reconnect on unexpected exit |
| `cfPhoneTunnel.protocol` | `auto` | `auto` (QUIC with `http2` fallback), `quic`, or `http2` |
| `cfPhoneTunnel.copyOnReady` | `true` | Copy public URL to clipboard once connected |
| `cfPhoneTunnel.cloudflaredPath` | `""` | Optional custom path to `cloudflared` |
| `cfPhoneTunnel.downloadMirrors` | `[""]` | Optional HTTPS mirror prefixes (`""` = direct GitHub; SHA-256 is always verified against the official GitHub release) |
| `cfPhoneTunnel.apiKeyFile` | `""` | Optional path to a local token file (plain text or Windows `.dpapi`) |
| `cfPhoneTunnel.checkFallbackIps` | 4 Cloudflare edge IPs | Fallback edge IPs for `/healthz` verification if local network resets direct connections |
| `cfPhoneTunnel.extraArgs` | `[]` | Extra CLI arguments passed to `cloudflared tunnel` |

## Known limitations

- Breezell's Plugin API (`apiVersion: 1`) does not expose a write API for **Settings › Phone › External address**, so quick tunnel URLs must be pasted manually after each start. Use **Fixed Domain** mode to configure it once permanently.

## Building from source

Requires Node.js 18+.

```bash
npm install
npm run validate
npm run package:open
```

This bundles `src/extension.js` into `dist/extension.js` and produces `xigong.cf-phone-tunnel-<version>.vsix` with full source code and source maps included.

## License

[MIT](LICENSE)
