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
- **Responsive** on phone, tablet and desktop, in light and dark

## How it works

```
Phone or laptop ── Tailscale (HTTPS) ── AgentDock on 127.0.0.1 ─┬─ claude   (stream-json)
                                              │                  ├─ codex    (app-server)
                                              └── Telegram bot   └─ agy      (Agent Client Protocol)
```

Each agent has an adapter that translates its output into one common format, so the page treats them all the same. Chats stay in each tool's own history.

## Requirements

- Linux with systemd
- Node.js 22.18 or newer
- [Tailscale](https://tailscale.com) on this computer and on the devices you will use
- `claude`, `codex` and `agy`, installed and signed in
- A Telegram account, if you want alerts

Built and tested with `claude` 2.1.358, `codex` 0.180.0 and `agy` 1.6.3.

## Setup

Run these in a normal terminal, in the project folder:

```bash
npm install
npm run build
npm run setup             # asks for a password; records your Tailscale account and address
npm run install-service   # starts it now and on every boot
loginctl enable-linger    # lets it start before you log in
tailscale serve --bg 4180 # makes it reachable from your own Tailscale devices
```

If Serve is off for your Tailscale network, the last command prints a link to enable it. `npm run setup` prints the address to open.

**Do not use `tailscale funnel`.** It would put a page that can run commands on your computer on the public internet.

### Telegram alerts (optional)

1. In Telegram, open the verified @BotFather, send `/newbot`, and choose a name and a username ending in `bot`.
2. Put the token in `~/.config/agentdock/config.json`. It is picked up within a few seconds.

   ```json
   "telegram": { "token": "your-token" }
   ```

3. On the page, open **Settings**, choose **Link my account**, and press Start in Telegram.

## Security

Anyone who gets in can run agents on your files, so:

- The server listens only on `127.0.0.1`. Tailscale is the only way in from other devices.
- Every request must come from your Tailscale account, and you must also log in with a password.
- Five wrong passwords lock logins for 15 minutes.
- Requests from other websites are refused, and images from the internet are blocked on the page.
- The bot answers only the linked Telegram account. Alerts contain the agent's name, what happened and a link, never commands or file names.
- The password (hashed) and bot token are stored outside this project, readable only by you.

## Everyday use

| Task | Command |
| --- | --- |
| Check it is running | `systemctl --user status agentdock` |
| Follow the log | `journalctl --user -u agentdock -f` |
| Stop or start it | `systemctl --user stop agentdock`, `systemctl --user start agentdock` |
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
| `server/auth.ts` | Identity, password and origin checks |
| `web/src/` | The React page |
| `scripts/` | Password setup and service installer |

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
