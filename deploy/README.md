# deploy

Production-like setup on a Linux host for https://stebritra.com (still Stellar testnet and sandbox services).

| File | Installed to |
|---|---|
| `stebritra-server.service` | `/etc/systemd/system/stebritra-server.service` |
| `nginx-stebritra.conf` | `/etc/nginx/sites-available/stebritra`, linked from `sites-enabled` |

- The service runs `server/` as an unprivileged dynamic user on `127.0.0.1:8790`.
- The env file stays root-only (`/root/secrets/stebritra/server.env`); systemd passes a copy to the service (`LoadCredential`, `ENV_FILE`).
- The database is `/var/lib/stebritra-server/stebritra.db` (`DB_FILE`).
- nginx terminates TLS (Let's Encrypt, certbot), proxies everything to the service, limits POST requests to 30 per minute per IP (burst 20) and sets security headers (CSP, HSTS).

Install (as root, from the repository root):

```sh
cp deploy/stebritra-server.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now stebritra-server
cp deploy/nginx-stebritra.conf /etc/nginx/sites-available/stebritra
ln -s ../sites-available/stebritra /etc/nginx/sites-enabled/stebritra
nginx -t && systemctl reload nginx
certbot --nginx -d stebritra.com -d www.stebritra.com --redirect
```

After a code change: `systemctl restart stebritra-server`. Logs: `journalctl -u stebritra-server -f`.

Public endpoints: web pages and `GET /api/*` are open. `POST /ttn/uplink` needs the TTN webhook secret. Payout and changing a gateway owner need the operator token.
