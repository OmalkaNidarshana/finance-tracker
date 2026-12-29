# Deploying Anovex Finance to AWS Lightsail

This app is one Node.js process with a built-in SQLite database — no separate
database server, no Docker, no build step. That keeps the Lightsail setup short.

Total cost: the **$5/mo Lightsail instance** (512 MB RAM is enough) + optional
$0 (Lightsail includes a static IP free while attached to an instance).

---

## 1. Create the instance

1. AWS Console → **Lightsail** → **Create instance**.
2. Platform: **Linux/Unix**. Blueprint: **OS Only → Ubuntu 24.04 LTS**.
3. Plan: the **$5/month** plan (1 GB RAM) is plenty for personal use.
4. Name it (e.g. `ledger-app`) → **Create instance**.
5. Once running, open the instance → **Networking** tab → click **Create static IP**, attach it to this instance. This keeps your address stable across reboots.
6. Still on **Networking**, make sure firewall rules allow: **SSH (22)**, **HTTP (80)**, **HTTPS (443)**.

## 2. Connect and install Node

Use the browser-based SSH button on the instance page, or SSH from your machine
with the downloaded key. Then:

```bash
sudo apt update && sudo apt upgrade -y
# Node.js 20 LTS via NodeSource
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs nginx
node -v   # confirm v20.x
```

## 3. Upload the app

From your own computer (not the server), zip and copy the project up:

```bash
# on your computer, inside the finance-tracker folder
scp -i /path/to/your-lightsail-key.pem -r ./finance-tracker ubuntu@YOUR_STATIC_IP:/home/ubuntu/
```

(Or `git clone` your own repo if you push this project to GitHub/GitLab first —
either works equally well.)

## 4. Configure and install on the server

```bash
cd /home/ubuntu/finance-tracker
npm install --omit=dev

cp .env.example .env
# Generate a password hash for logging into the app:
node scripts/set-password.js "choose-a-strong-password"
# Copy the printed APP_PASSWORD_HASH=... line into .env

# Generate a random session secret and put it in .env too:
echo "SESSION_SECRET=$(openssl rand -hex 32)"
nano .env    # paste in APP_PASSWORD_HASH and SESSION_SECRET, save & exit
```

Your `.env` should end up looking like:

```
PORT=3000
NODE_ENV=production
SESSION_SECRET=<long random string>
APP_PASSWORD_HASH=<hash printed by set-password.js>
DATA_DIR=./data
```

Test it runs:

```bash
node server.js
# visit http://YOUR_STATIC_IP:3000 in a browser to sanity-check, then Ctrl+C
```

## 5. Keep it running with systemd (auto-restart, starts on boot)

```bash
sudo tee /etc/systemd/system/ledger.service > /dev/null << 'EOF'
[Unit]
Description=Anovex Finance
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/finance-tracker
ExecStart=/usr/bin/node server.js
Restart=on-failure
EnvironmentFile=/home/ubuntu/finance-tracker/.env

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now ledger
sudo systemctl status ledger   # should say "active (running)"
```

## 6. Put Nginx in front (so you can use port 80/443 and a domain)

```bash
sudo tee /etc/nginx/sites-available/ledger > /dev/null << 'EOF'
server {
    listen 80;
    server_name YOUR_DOMAIN_OR_IP;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
EOF

sudo ln -s /etc/nginx/sites-available/ledger /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl restart nginx
```

Visit `http://YOUR_STATIC_IP` — the app should load.

## 7. (Recommended) Point a domain and enable free HTTPS

If you have a domain, point an **A record** at your static IP, then:

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com
```

Certbot edits the Nginx config for HTTPS and sets up auto-renewal. Without a
domain, you can still use the app over plain HTTP with the static IP — fine
for personal use, just not encrypted in transit.

If you go HTTPS-only, also remove `DISABLE_SECURE_COOKIE` from `.env` if you added
it for testing — the session cookie should be marked `secure` in production.

## 8. Everyday use

- Open `http://YOUR_STATIC_IP` (or your domain) in your phone's browser, then
  **"Add to Home Screen"** — the app installs as a PWA and opens full-screen
  like a native app, works offline for viewing cached data, and needs no App
  Store submission.
- To update the app later: back up `data/ledger.db` (see below), `git pull` (or
  re-`scp` changed files), run `npm install --omit=dev`, then
  `sudo systemctl restart ledger`. New database tables are added on start.
- Set `TZ` in `.env` (e.g. `TZ=Asia/Colombo`) so due dates, reminders and
  recurring entries follow your local day. Notifications need HTTPS.
- Your data lives in `finance-tracker/data/ledger.db`. Back it up periodically:
  `scp ubuntu@YOUR_STATIC_IP:/home/ubuntu/finance-tracker/data/ledger.db ./backup-$(date +%F).db`
  Lightsail also offers automatic instance snapshots under **Snapshots** in
  the console if you want zero-effort backups of the whole server.

## Changing your password later

```bash
cd /home/ubuntu/finance-tracker
node scripts/set-password.js "your-new-password"
nano .env   # replace APP_PASSWORD_HASH with the new value
sudo systemctl restart ledger
```
