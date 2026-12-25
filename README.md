# AgentDock

One private web page for running Claude Code, OpenAI Codex and Google Antigravity on your own computer, from your phone or any other device.

Pick an agent, a model and a folder, send a prompt, and watch it work live. When an agent needs permission and you are not looking at the page, Telegram tells you.

You do not need to keep a terminal open. AgentDock starts the agents itself, in the background, when you send a message.

It drives the official command-line tools with the subscriptions you are already signed in to. It uses no API keys and never reads or copies login tokens.

> This is a personal, single-user tool, not affiliated with Anthropic, OpenAI or Google. Check that your use fits each provider's terms.

## Features

- **Live chat** with Claude Code, Codex and Antigravity, with several running at once; one or two of them is enough
- **Approvals** on the page, with the command or code diff shown first
- **Modes** for each agent: ask, accept edits, plan, auto, and skip all approvals (with a warning)
- **Photos and files**: attach them from your phone, or paste them; large photos are made smaller first
- **Message queue**: write the next message while an agent works, and it is sent when the agent finishes
- **Git panel**: see a project's changes, then commit, push or undo chosen files
- **Saved prompts**: keep what you ask often, one tap away
- **Projects or general chat**: browse to a folder, or chat without one
- **Search**: finds chats by title or by what was said in them
- **Past sessions**: lists and continues chats started here, in a terminal, or in the Antigravity desktop app
- **Usage limits** for each agent, on the page and in Telegram
- **Telegram alerts** for permission needed, finished and failed, sent only when no page is on screen
- **Telegram commands** for status, limits, stopping an agent and muting alerts
- **Private by default**, over Tailscale, your own domain or an SSH tunnel
- **Always on**: starts with your computer and restarts by itself if it stops
- **Responsive** on phone, tablet and desktop, in light and dark

## How it works

```
Phone or laptop ─┬─ Tailscale ───┐                  ┌─ claude   (stream-json)
                 ├─ your domain ─┼─── AgentDock ────┼─ codex    (app-server)
                 └─ SSH tunnel ──┘        │         └─ agy      (Agent Client Protocol)
                                    Telegram bot
```

Each agent has an adapter that translates its output into one common format, so the page treats them all the same. Chats stay in each tool's own history; AgentDock keeps a small index and a private copy of the messages for searching.

## Install

You need:

- Ubuntu 22.04 or newer (recommended), or another Linux with systemd and glibc 2.28 or newer, on Intel/AMD or ARM. Ubuntu 20.04 should work too, except **Undo** in the Git panel, which needs Git 2.26. Ubuntu 18.04 and Alpine do not work.
- At least one of `claude`, `codex` and `agy`, installed and signed in. Sign in once in a terminal; after that no terminal is needed.
- [Tailscale](https://tailscale.com) on this computer and your phone, if you want to open it from your phone (recommended)
- Git, for the Git panel, and a Telegram account, for alerts (both optional)

Then run this as your normal user, without `sudo`:

```bash
curl -fsSL https://github.com/rjnmav/agentdock/releases/latest/download/install.sh | bash
```

It downloads the newest release, checks it, asks you to choose a password, and starts AgentDock now and on every boot. Node.js is included. Everything goes in your home folder. You can [read the script](install.sh) first.

**With Tailscale**, run this once so your other devices can reach it. If Serve is off for your network, it prints a link to turn it on.

```bash
tailscale serve --bg 4180
```

Then open the address the installer printed, on any device signed in to your Tailscale account.

**Without Tailscale**, open `http://localhost:4182` on the same computer, or see [other ways to connect](#other-ways-to-connect).

**Do not use `tailscale funnel`.** It would put a page that can run commands on your computer on the public internet.

### The agentdock command

| Command | What it does |
| --- | --- |
| `agentdock status` | Is it running, its address, and which agents it found |
| `agentdock setup` | Change the password (signs out every device) |
| `agentdock access` | See or change the ways to connect |
| `agentdock logs -f` | Follow the log |
| `agentdock start`, `stop`, `restart` | Start, stop or restart it. Restart after installing another agent |
| `agentdock update` | Install the newest release. If it does not start, the old version is put back |
| `agentdock uninstall` | Remove it. It asks before deleting your settings and data |

If the command is not found, add `~/.local/bin` to your `PATH`, or log out and in again.

Restarting or updating interrupts any agent that is working, and asks first. The chat is kept, and a new message continues it.

### Other ways to connect

You can use your own domain (Cloudflare Tunnel, Caddy, nginx or a rented server) or an SSH tunnel, instead of Tailscale or alongside it. See [docs/access.md](docs/access.md). A domain login also needs a code from an authenticator app.

### Telegram alerts (optional)

1. In Telegram, open the verified @BotFather, send `/newbot`, and choose a name and a username ending in `bot`.
2. Put the token in `~/.config/agentdock/config.json`. It is picked up within a few seconds.

   ```json
   "telegram": { "token": "your-token" }
   ```

3. On the page, open **Settings**, choose **Link my account**, and press Start in Telegram.

| Command | What it does |
| --- | --- |
| `/status` | What each agent is doing, and what finished today |
| `/usage` | Usage limits for each agent |
| `/stop` | Stops the running agent; with several, it asks which one |
| `/mute 2h` | Pauses alerts (`30m`, `2h`, `1d`, up to `7d`). Requests still waiting afterwards are announced then |
| `/unmute` | Turns alerts back on |

The bot can also warn you at 80% of a usage limit and when it resets, remind you once about a request that has waited 30 minutes, tell you when AgentDock restarted or the disk is nearly full, and send a daily summary. Turn each one on or off in **Settings**.

## Using the page

1. Tap **New chat**, then pick an agent, a model and a mode. **Ask** is the default: the agent asks before it changes anything.
2. Choose **Project** and a folder, or **General chat** for no folder.
3. Write a message and press **Start**. You can close the page; the agent keeps working.
4. When it needs permission, open the chat, check the command or diff, and approve or deny it. Requests wait until you answer.

To continue an old chat, tap it in the list and send a message. This also works for chats started in a terminal.

More things you can do:

- **Attach a photo or file:** tap **+** next to the message box, or paste or drag it in on a computer. The limit is 25 MB per file.
- **Saved prompts:** tap **+**, then a prompt to put it in the message box. You can check it before sending. Add, edit and delete prompts in the same place.
- **Queue a message:** send it while the agent is working. Queued messages go one at a time and can be edited or removed. The queue pauses after a stop, a failure or a restart; **Send now** continues it.
- **Git panel:** tap the branch icon in a project chat. Tick the files you want, then commit or undo them; pushing asks first. Undone changes go into Git's stash, and **Put back** restores them.
- **Search:** type in the search box above the chat list. Results under **In messages** open at the matching message. The first search may take a minute while older chats are read.

## Security

Anyone who gets in can run agents on your files, so:

- The server listens only on `127.0.0.1`. Nothing is reachable from outside until you set up a way in.
- Each way in has its own port and rules: Tailscale needs your Tailscale account and password; a domain needs your password and an authenticator code.
- Five failed logins lock that visitor out for 15 minutes.
- A public domain is always riskier than Tailscale. Use it only if you need it.
- Requests from other websites are refused, and images from the internet are blocked on the page.
- The bot answers only the linked Telegram account. It cannot approve requests or send prompts. Alerts contain the agent's name, what happened and a link, never commands or file names.
- The password (hashed) and bot token are stored outside this project, readable only by you.

## Run it from the source

Use this to change the code. You need Node.js 22.18 or newer, and Git.

```bash
git clone https://github.com/rjnmav/agentdock.git
cd agentdock
npm install
npm run build
npm run setup             # choose a password
npm run install-service   # starts it now and on every boot, from this folder
```

Keep the folder where it is, because the service points to it. After a change, run `npm run build && systemctl --user restart agentdock`. To update, run `git pull && npm install` first. Use `npm run access` in place of `agentdock access`.

## Development

```bash
npm test
npm run typecheck
npm run build && npm run release   # builds the downloads into release/
python3 test/install.py             # tests installing, updating and removing them
```

To publish a release, change the version with `npm version 0.3.0 --no-git-tag-version`, write `docs/releases/v0.3.0.md`, commit, then push a tag: `git tag v0.3.0 && git push origin main v0.3.0`. GitHub tests the installer on Intel/AMD and ARM before it publishes.

| Path | Contents |
| --- | --- |
| `shared/protocol.ts` | The common format for messages, tools and permissions |
| `server/adapters/` | One adapter per agent |
| `server/chats.ts` | Sessions, approvals and the combined chat list |
| `server/alerts.ts`, `server/telegram.ts` | When to alert, and the bot |
| `server/watch.ts` | Limit warnings, restart and disk alerts, daily summary |
| `server/git.ts`, `server/search.ts`, `server/uploads.ts` | Git panel, message search, attached files |
| `server/auth.ts`, `server/totp.ts` | Identity, password, authenticator code and origin checks |
| `web/src/` | The React page |
| `scripts/`, `install.sh` | The `agentdock` command, the installer and the release build |

Where things are kept:

- `~/.local/lib/agentdock/`: the installed program, with the version before it
- `~/.config/agentdock/config.json`: settings and secrets
- `~/.local/share/agentdock/`: a small chat index, the approval log, queued messages, saved prompts, a copy of your messages for searching (`search.db`), attached files (`uploads/`), and folders for general chats

## Known limits

- Linux only. macOS and Windows are not supported yet. Every release is tested on Ubuntu 22.04 and 24.04; other systems are not tested.
- The installer checks that a download is complete and undamaged. The checksum comes from the same GitHub release, so it does not protect you if the release itself were tampered with.
- Codex calls its app-server interface experimental, so an update may break it. Run a quick chat with each agent after updating it. Built and tested with `claude` 2.1.358, `codex` 0.180.0 and `agy` 1.6.3.
- Antigravity does not ask before writing to temporary folders such as `/tmp`, even in Ask mode.
- In Ask mode, agents may still run commands they consider read-only, and allow rules you have set in each tool still apply.
- Continuing a chat from the Antigravity app works on a copy, so later messages do not sync in either direction.
- Claude Code deletes its own old chats after 30 days by default. Its `cleanupPeriodDays` setting controls this.
- In Ask mode, Codex asks before opening an attached file that is not a picture.
- Attached files are kept until you delete them from `~/.local/share/agentdock/uploads`.
- There is no voice, or switching provider within a chat.

## License

[MIT](LICENSE)
