# AgentDock

One private web page for running Claude Code, OpenAI Codex and Google Antigravity on your own computer, from your phone or any other device.

Pick an agent, a model and a folder, send a prompt, and watch it work live. When an agent needs permission and you are not looking at the page, Telegram tells you.

It drives the official command-line tools with the subscriptions you are already signed in to. It uses no API keys and never reads or copies login tokens.

> This is a personal, single-user tool, not affiliated with Anthropic, OpenAI or Google. Check that your use fits each provider's terms.

## Features

- **Live chat** with all three agents, with several running at once
- **Approvals** on the page, with the command or code diff shown first
- **Modes** for each agent: ask, accept edits, plan, auto, and skip all approvals (with a warning)
- **Projects or general chat**: browse to a folder, or chat without one
- **Past sessions**: lists and continues chats started here, in a terminal, or in the Antigravity desktop app
- **Usage limits** for all three, on the page and with `/usage` in Telegram
- **Telegram alerts** for permission needed, finished and failed, sent only when no page is on screen
- **Private by default**, over Tailscale, your own domain or an SSH tunnel
- **Responsive** on phone, tablet and desktop, in light and dark

## How it works

```
Phone or laptop ─┬─ Tailscale ───┐                  ┌─ claude   (stream-json)
                 ├─ your domain ─┼─── AgentDock ────┼─ codex    (app-server)
                 └─ SSH tunnel ──┘        │         └─ agy      (Agent Client Protocol)
                                    Telegram bot
```

Each agent has an adapter that translates its output into one common format, so the page treats them all the same. Chats stay in each tool's own history.

## Requirements

- Linux with systemd
- Node.js 22.18 or newer
- One way to connect: [Tailscale](https://tailscale.com) (recommended), your own domain, or SSH
- `claude`, `codex` and `agy`, installed and signed in
- A Telegram account, if you want alerts

Built and tested with `claude` 2.1.358, `codex` 0.180.0 and `agy` 1.6.3.

## Setup

Run these in a normal terminal, in the project folder:

```bash
npm install
npm run build
npm run setup             # asks for a password; turns on Tailscale if it is available
npm run install-service   # starts it now and on every boot
loginctl enable-linger    # lets it start before you log in
tailscale serve --bg 4180 # makes it reachable from your own Tailscale devices
```

If Serve is off for your Tailscale network, the last command prints a link to enable it. `npm run access` shows the address to open.

**Do not use `tailscale funnel`.** It would put a page that can run commands on your computer on the public internet.

### Other ways to connect

You can use your own domain (Cloudflare Tunnel, Caddy, nginx or a rented server) or an SSH tunnel, instead of Tailscale or alongside it. See [docs/access.md](docs/access.md). A domain login also needs a code from an authenticator app.

### Telegram alerts (optional)

1. In Telegram, open the verified @BotFather, send `/newbot`, and choose a name and a username ending in `bot`.
2. Put the token in `~/.config/agentdock/config.json`. It is picked up within a few seconds.

   ```json
   "telegram": { "token": "your-token" }
   ```

3. On the page, open **Settings**, choose **Link my account**, and press Start in Telegram.

## Security

Anyone who gets in can run agents on your files, so:

- The server listens only on `127.0.0.1`. Nothing is reachable from outside until you set up a way in.
- Each way in has its own port and rules: Tailscale needs your Tailscale account and password; a domain needs your password and an authenticator code.
- Five failed logins lock that visitor out for 15 minutes.
- A public domain is always riskier than Tailscale. Use it only if you need it.
- Requests from other websites are refused, and images from the internet are blocked on the page.
- The bot answers only the linked Telegram account. Alerts contain the agent's name, what happened and a link, never commands or file names.
- The password (hashed) and bot token are stored outside this project, readable only by you.

## Everyday use

| Task | Command |
| --- | --- |
| Check it is running | `systemctl --user status agentdock` |
| Follow the log | `journalctl --user -u agentdock -f` |
| Stop or start it | `systemctl --user stop agentdock`, `systemctl --user start agentdock` |
| See or change ways to connect | `npm run access` |
| Change the password | `npm run setup` (signs out every device) |
| Apply code changes | `npm run build && systemctl --user restart agentdock` |

Restarting interrupts any agent that is working. Its chat is kept, and a new message continues it.

## Development

```bash
npm test
npm run typecheck
```

| Path | Contents |
| --- | --- |
| `shared/protocol.ts` | The common format for messages, tools and permissions |
| `server/adapters/` | One adapter per agent |
| `server/chats.ts` | Sessions, approvals and the combined chat list |
| `server/alerts.ts`, `server/telegram.ts` | When to alert, and the bot |
| `server/auth.ts`, `server/totp.ts` | Identity, password, authenticator code and origin checks |
| `web/src/` | The React page |
| `scripts/` | Password setup, ways to connect, and service installer |

Data kept outside the project:

- `~/.config/agentdock/config.json`: settings and secrets
- `~/.local/share/agentdock/`: a small chat index, the approval log, and folders for general chats

## Known limits

- Codex calls its app-server interface experimental, so an update may break it. Run a quick chat with each agent after updating.
- Antigravity does not ask before writing to temporary folders such as `/tmp`, even in Ask mode.
- In Ask mode, agents may still run commands they consider read-only, and allow rules you have set in each tool still apply.
- Continuing a chat from the Antigravity app works on a copy, so later messages do not sync in either direction.
- Claude Code deletes its own old chats after 30 days by default. Its `cleanupPeriodDays` setting controls this.
- There is no file upload, voice, or switching provider within a chat.
