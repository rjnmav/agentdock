# Ways to connect

AgentDock can run commands on your computer, so it never listens to the network itself. Each way in has its own port on `127.0.0.1` and its own login rules, and you can use several at once.

| Way | Good for | Port | Login |
| --- | --- | --- | --- |
| Tailscale | Most people. Nothing is public. | 4180 | Your Tailscale account and password |
| Your own domain | Any browser, with nothing to install | 4181 | Password and authenticator code |
| Local or SSH tunnel | This computer, or if you already use SSH | 4182 | Password |

See what is on, and change it. In a copy of the source, type `npm run access -- ` in place of `agentdock access`, and restart with `systemctl --user restart agentdock`.

```bash
agentdock access
agentdock access domain agents.example.com
agentdock access local on
agentdock access tailscale off
agentdock access alerts domain      # which address Telegram links open
agentdock restart                     # apply changes; interrupts agents that are working
```

Never open these ports to the network, and never point a proxy or tunnel for your domain at port 4180 or 4182. Those ports have different login rules.

## Tailscale

```bash
agentdock access tailscale on
tailscale serve --bg 4180
```

Do not use `tailscale funnel`: it makes the page public.

## Your own domain

**A public address can be reached by anyone, so consider Tailscale first.** If you use a domain, choose a long password. After five failed logins, that visitor is locked out for 15 minutes. Logins last 7 days.

First run this. It shows a QR code for your authenticator app:

```bash
agentdock access domain agents.example.com
agentdock restart
```

Then choose one of the options below. Each must serve HTTPS, pass the `Host` header on, and support WebSockets.

### Cloudflare Tunnel

This works without opening ports on your router. Your domain must use Cloudflare for DNS. Cloudflare decrypts the traffic, so it can technically see it.

```bash
cloudflared tunnel login
cloudflared tunnel create agentdock
cloudflared tunnel route dns agentdock agents.example.com
```

In `~/.cloudflared/config.yml`:

```yaml
tunnel: agentdock
credentials-file: /home/you/.cloudflared/TUNNEL-ID.json
ingress:
  - hostname: agents.example.com
    service: http://127.0.0.1:4181
  - service: http_status:404
```

Start it with `cloudflared tunnel run agentdock`. For a second lock in front of the page, add a Cloudflare Access policy that allows only your email address.

### Caddy

Use this if your router forwards ports 80 and 443 to this computer. Caddy gets and renews the certificate itself.

```caddyfile
agents.example.com {
	reverse_proxy 127.0.0.1:4181
}
```

### nginx

You need a certificate, for example from Certbot.

```nginx
server {
    listen 443 ssl;
    server_name agents.example.com;
    ssl_certificate     /etc/letsencrypt/live/agents.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/agents.example.com/privkey.pem;

    client_max_body_size 30m;   # attached files can be up to 25 MB

    location / {
        proxy_pass http://127.0.0.1:4181;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }
}
```

### A server you rent (VPS)

Use this if your home connection cannot accept incoming traffic. Point the domain at the server and run Caddy there with the same configuration as above. Then keep this running on your computer:

```bash
ssh -N -R 127.0.0.1:4181:127.0.0.1:4181 -o ServerAliveInterval=30 you@your-server
```

Anyone who controls that server could read the traffic.

## Local or SSH tunnel

```bash
agentdock access local on
```

On this computer, open `http://localhost:4182`. From another one, run this and open the same address there:

```bash
ssh -N -L 4182:127.0.0.1:4182 you@your-computer
```

## Lost your authenticator?

On this computer, run `agentdock access domain new-code`. It makes a new code and signs out every device.
