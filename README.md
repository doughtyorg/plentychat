# PlentyChat

The open-source customer support desk: a shared inbox, live chat Messenger, email, tickets, Help Center, workflows and
campaigns, with unlimited teammates and workspaces. A self-hosted alternative to Intercom.

Don't want to run a server? [plentychat.co](https://plentychat.co) hosts it for you.

## Plans

| | Free | Pro |
| --- | --- | --- |
| Price | $0 | $49/month per workspace |
| Inbox, Messenger, email, tickets, Help Center, workflows, campaigns, reports | ✓ | ✓ |
| Unlimited teammates and workspaces | ✓ | ✓ |
| SAML, SCIM, SLAs, activity log | ✓ | ✓ |
| AI chatbot that answers customers, with your own AI key | | ✓ |
| Hide "Powered by PlentyChat" | | ✓ |

Prices are the same self-hosted and hosted.

## Install with Docker

You need a server with [Docker](https://docs.docker.com/engine/install/), ports 80 and 443 open, and a domain name
(for example `support.example.com`) whose DNS points to it.

```sh
git clone https://github.com/doughtyorg/plentychat.git
cd plentychat
./setup.sh support.example.com you@example.com
docker compose up -d
```

`setup.sh` writes `.env` with new random keys and prints your first password. Open `https://support.example.com`, sign
in with your email address and that password, and choose **Get started**. HTTPS certificates are set up for you.

To send and receive email, fill in the email settings in `.env`, then run `docker compose up -d` again.

### Update

Back up first (below), then:

```sh
git pull
docker compose up -d --build
```

### Back up

Your data is one SQLite database in the `data` volume, and `.env` holds the keys that unlock parts of it. Keep both.

```sh
docker compose stop app
docker compose cp app:/var/lib/bettercom "./backup-$(date +%Y-%m-%d-%H%M%S)"
docker compose start app
```

### Restore

On the same server or a new one, put your `.env` and the backup's folder in the `plentychat` folder. Write that folder's
name in the first line. This replaces whatever is in the `data` volume:

```sh
BACKUP=backup-2027-01-31-090000
docker compose stop app
docker compose run --rm --no-deps --user root --volume "$PWD/$BACKUP:/backup:ro" app \
  sh -c 'test -f /backup/support.sqlite && rm -rf /var/lib/bettercom/* && cp -r /backup/. /var/lib/bettercom && chown -R node:node /var/lib/bettercom'
docker compose up -d
```

If it can't find the backup, it leaves your data as it was.

**Pro after a restore.** A license works on one server at a time. At the same address, a restored server takes it over by
itself about two days after the old one is off. To move it at once, or to a new address, open **Billing and usage** and
choose **Move Pro here**. Both ways count as a move, and a license can move three times in
30 days.

## Try it on your computer

With [Node.js](https://nodejs.org/) 22.13 or later:

```sh
npm ci
npm run demo
```

Open [http://127.0.0.1:3000/desk](http://127.0.0.1:3000/desk) and choose **Open demo workspace**.

## Upgrade to Pro

1. Open **Settings → Workspace → Billing and usage** and choose **Upgrade to Pro**.
2. Pay on Stripe's page. You come back to a workspace on Pro; there's no license key to copy.
3. Set the AI keys in `.env`: `SUPPORT_OPENROUTER_API_KEY` answers customers, and `SUPPORT_OPENAI_API_KEY` lets the
   agent search your knowledge by meaning. You pay those providers directly.
4. Set your agent to **Live in Messenger** under **AI Agent → Settings**.

Change your card or cancel under **Manage subscription** on the same page. The license covers one workspace on
one server: a second server running a copy of the same database needs its own.

**What your server sends us.** Nothing until you start an upgrade. After that, once a day, it sends plentychat.co its
license, address and a random renewal code, and when it needs them its workspace number and version. It never sends conversations, contacts or
email addresses. If plentychat.co can't be reached, Pro keeps working for up to 14 days (3 days in
the two months after a license moves).

## Settings

`.env.example` lists the common settings, and [docs/guide.md](docs/guide.md) explains every feature and setting,
including Google sign-in, Facebook and Instagram, and Amazon SES.

## License

Most of PlentyChat is under the [MIT License](LICENSE). The Messenger and the Pro AI engine are under the
[PlentyChat License](LICENSE-PLENTYCHAT.md): free to use, but the "Powered by PlentyChat" link stays unless the
workspace is on Pro.

Found a security problem? See [SECURITY.md](SECURITY.md).
