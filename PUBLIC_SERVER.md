# Make This Workstation a Public Server (Interview.AI)

Access the app from another WiFi, mobile data, or another city using your **public IP** and router **port forwarding**.

Example URLs:

- Frontend: `http://YOUR_PUBLIC_IP:3000`
- Backend API: `http://YOUR_PUBLIC_IP:5000`

---

## Step 1 — Start the app (already configured for `0.0.0.0`)

From the project root:

```bat
start_all.bat
```

- **Backend** listens on `0.0.0.0:5000` (all interfaces).
- **Frontend** listens on `0.0.0.0:3000`.

For API calls from phones/other PCs, set in `backend/.env`:

```env
PUBLIC_SERVER=1
```

This enables CORS from any origin in development (required when frontend and API use your LAN/public IP).

---

## Step 2 — Find your LAN IP

```bat
ipconfig
```

Use **IPv4 Address** (e.g. `192.168.1.5`).

---

## Step 3 — Test on the same WiFi

On a phone on the **same** network:

```text
http://192.168.1.5:3000
```

If the UI loads and interviews work, the server bind is correct.

---

## Step 4 — Windows Firewall

PowerShell **as Administrator**:

```powershell
cd C:\Users\vignan\Desktop\interview-main
.\setup_public_firewall.ps1
```

Or manually:

```powershell
New-NetFirewallRule -DisplayName "Interview.AI Backend" -Direction Inbound -Protocol TCP -LocalPort 5000 -Action Allow
New-NetFirewallRule -DisplayName "Interview.AI Frontend" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow
```

---

## Step 5 — Router port forwarding

Log in to the router (`192.168.1.1` or `192.168.0.1`) → **Port Forwarding** / **Virtual Server**.

| Name     | External | Internal | Internal IP   | Protocol |
| -------- | -------- | -------- | ------------- | -------- |
| Frontend | 3000     | 3000     | 192.168.1.5   | TCP      |
| Backend  | 5000     | 5000     | 192.168.1.5   | TCP      |

Use your PC’s LAN IP. Reserve it in DHCP or set a **static IPv4** on Windows so it does not change after reboot.

---

## Remote friend (Option B) — quick checklist

1. Run `start_all.bat` on your PC (leave it running).
2. Run `setup_public_firewall.ps1` as **Administrator**.
3. Router `http://172.21.43.1` → port forward **3000** and **5000** → **172.21.43.5**.
4. Public IP: https://ifconfig.me → send friend `http://PUBLIC_IP:3000`.
5. Friend tests from **mobile data** (not your WiFi).

If it fails (college network / CGNAT): run `start_ngrok_friend.bat` and send the **frontend** ngrok HTTPS link; set `NEXT_PUBLIC_API_URL` to the **backend** ngrok URL in `frontend/.env.local`, restart frontend.

Helper scripts: `start_remote_friend.bat` (shows your link), `start_ngrok_friend.bat` (tunnel fallback).

---

## Step 6 — Public IP and test from another network

Search **what is my ip** (e.g. `49.205.x.x`).

From **mobile data** or another WiFi (not your home WiFi):

```text
http://49.205.x.x:3000
```

---

## CGNAT warning

Compare **router WAN IP** with **Google “my ip”**. If they differ, your ISP uses **CGNAT** and port forwarding will not work. Use **Cloudflare Tunnel** or **ngrok** instead.

---

## Frontend API URL

When you open the site via `http://192.168.x.x:3000` or your public IP, the app automatically calls the API on the **same host** on port `5000`.

Optional: in `frontend/.env.local` set:

```env
# Leave empty or use your public/LAN URL when testing remotely:
# NEXT_PUBLIC_API_URL=http://YOUR_PUBLIC_IP:5000
```

Do **not** use `127.0.0.1` in `.env.local` if clients connect from other devices (the app overrides that when needed).

---

## Common problems

| Problem                    | Fix                                      |
| -------------------------- | ---------------------------------------- |
| Works on PC, not on phone  | Firewall or wrong LAN IP                 |
| Works on WiFi, not outside | Port forwarding or CGNAT                 |
| UI loads, API errors       | Forward port **5000**, set `PUBLIC_SERVER=1` |
| Stops after reboot         | Static LAN IP or DHCP reservation        |
