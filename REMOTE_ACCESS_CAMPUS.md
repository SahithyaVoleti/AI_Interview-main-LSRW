# Remote access from campus network (172.21.x)

**LAN works:** `http://172.21.43.5:3000`  
**Public IP fails:** normal on college/office networks — inbound ports are blocked unless IT opens them.

---

## Option 1 — Ask campus IT (true public IP, no extra software)

Send this to your network / IT helpdesk:

> Please allow inbound TCP port forwarding from our institution's public IP to my workstation:
>
> - **Internal host:** `172.21.43.5`  
> - **TCP ports:** `3000` (web app) and `5000` (API)  
> - **Purpose:** temporary student project demo for external reviewer  
>
> After this is configured, external users will use:  
> `http://<our-public-ip>:3000` (check https://ifconfig.me on my PC)

After IT confirms, run `start_all.bat` and send your friend:

```text
http://YOUR_PUBLIC_IP:3000
```

They must test from **mobile data**, not campus WiFi.

---

## Option 2 — Home internet (you control the router)

1. Connect this PC to **home WiFi** (not campus).
2. Run `ipconfig` → note home LAN IP (e.g. `192.168.1.10`).
3. On **home router** (192.168.1.1), port-forward **3000** and **5000** → that LAN IP.
4. Run `start_all.bat`.
5. Send friend `http://HOME_PUBLIC_IP:3000` from https://ifconfig.me.

---

## Option 3 — Tailscale (remote, works on campus, no port forward)

Both you and your friend install free [Tailscale](https://tailscale.com/download/windows).

1. Install and sign in on **your PC** and **friend's device**.
2. On your PC, run `start_all.bat`.
3. In Tailscale app, note **your Tailscale IP** (e.g. `100.101.102.103`).
4. Send friend:

```text
http://100.x.x.x:3000
```

(replace with your Tailscale IP)

This is still IP-based access, but over a private VPN — not blocked by campus NAT.

---

## Why `http://117.x.x.x:3000` does not work today

| Layer | Status |
|-------|--------|
| App on your PC | OK (LAN works) |
| Windows firewall | OK (you ran setup script) |
| Campus inbound firewall | **Blocks** — needs IT or home network |

There is no setting inside Interview.AI to fix this; the block is **outside your PC**.
