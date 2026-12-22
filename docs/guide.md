# PlentyChat guide

A standalone support desk with multiple workspaces, team inboxes, internal notes, and an embeddable live-chat widget.

## Quick start

1. Install [Node.js](https://nodejs.org/) 22.13 or later.
2. In this folder, install the app's packages:

   ```sh
   npm ci
   ```

3. Start the support desk:

   ```sh
   npm start
   ```

4. Open [http://127.0.0.1:3000/desk](http://127.0.0.1:3000/desk). On your own computer you're signed in automatically.
5. Choose **Get started** at the top of the sidebar. It walks you through nine short steps: add your company name, personalize Messenger, add it to your website, train your AI agent, connect your support email, invite your team, set office hours, publish a help article, and try a test conversation. Each step shows exactly what to click, and it checks itself off when it's done. You can reopen the guide any time from **Settings → Workspace → Setup guide**.

Before customers can reach you, the desk must run at a public `https://` address with `SUPPORT_PASSWORD` set. See [Install the widget](#install-the-widget) for the server settings.

## Try the demo

Use Node.js 22.13 or later.

```sh
npm ci
npm run demo
```

Open [the support desk](http://127.0.0.1:3000/desk) and choose **Open demo workspace**. A new customer message reopens a closed conversation.

Demo conversations live in `data/support-demo.sqlite`. Run `npm start` for an empty inbox backed by `data/support.sqlite`. A fresh install creates a **Support Workspace**, which you can name with `SUPPORT_WORKSPACE_NAME`. Existing workspace names, chats, visitor sessions, and assignments carry forward. Run `npm test` to verify the app.

## Workspaces and teammates

1. Use the workspace name in the top bar to switch workspaces or select **Create workspace**.
2. As an owner, open **Team → Invite teammate** and enter the teammate’s name and email address. PlentyChat emails them a one-time link to join, and you can also copy the link and send it yourself. New teammates choose a password and sign in with that email address. To add an existing account to another workspace, use the email address it signs in with. Links expire after seven days. Developer workspaces don’t send email, so share their links yourself.
3. Assign a conversation in **Details → Assignee**. Queues show conversations assigned to you or to each teammate, and each account has its own unread state.
4. In a thread, choose **Note** and type `@` to select a teammate. They’ll see the conversation in **Mentions**. Customers only see messages sent through **Reply**.

Teammates sign in with their email address and password. Choose **Your account → Account settings** to see your name, sign-in email and @mention handle, change your email or password, and open two-factor sign-in and Google settings. A new email address takes effect once you open the confirmation link sent to it, and the old address gets a notice of the change. Changing your password signs you out on your other devices. On the sign-in page, **Forgot password?** emails a reset link that works once within an hour; a reset signs the account out everywhere and leaves two-factor sign-in in place. Accounts created before email sign-in keep signing in with their username until they add an email address, and Account settings asks them to add one.

These account emails go out through the [email delivery](#email-delivery) settings, from `SUPPORT_EMAIL_FROM` with `SUPPORT_SERVICE_NAME` as the sender name. A local server without email delivery prints them to its console, so you can open the links while developing. A public server without email delivery changes an email address straight away, doesn’t offer **Forgot password?**, and leaves invitations to be shared by link.

Open **Settings** in the header to find workspace controls by name. Use **Messenger display name** from your account menu to set an alias in the current workspace. Customers see that name in Messenger and teammates see the account name in the Inbox.

Workspace owners can set session duration and separate network rules for the desk and server APIs in **Access controls**. **Security health check** links to the corresponding controls. **Teammate activity** records supported settings changes with their actor and time. **Content redaction** applies configured patterns to newly saved conversation text before it is stored or exported. **Import from Intercom** (documented in `/intercom-importer-guide`) connects to Intercom’s REST API (US, EU, or AU regions) with unlimited resumable pagination or accepts Intercom JSON/CSV export bundles to idempotently migrate teams, tags, custom attributes, companies, contacts, contact events (event details from Intercom’s last 90 days, plus the first and last time and total count of older events; imported events don’t start sequences or campaigns), contact segments (with the contacts in each, as Intercom’s API doesn’t share segment rules), conversations (with replies, internal notes, local image attachments, tags, and CSAT ratings), Help Centers, collections, multilingual articles with mirrored images, rewritten internal links, and 301 URL redirects (including custom Help Center domains), Help Center and Messenger branding, macros (saved replies), tickets, draft sequences/outbound campaigns (via Intercom Content Data Export or bundle), and draft workflows. After the move, **Bring in replies sent to Intercom** checks Intercom every 2 minutes for customer replies to emails Intercom sent and adds them to the matching conversation; it stores the token encrypted with `SUPPORT_AI_SECRET_KEY`. Conversations that started as an email in Intercom are imported as email conversations when the workspace has an address to reply from; for ones imported as chats before that, **Switch email conversations to email** (shown while the reply sync is on) asks Intercom which imported conversations started as an email and turns them into email conversations, so teammates' replies go to the customer's inbox (conversations the customer continued in the Messenger stay chats). **Historical import** accepts local JSON case archives and repeatable chronological deltas. **Delete workspace** is available for secondary workspaces and requires its exact slug.

Under **Teammates and seats**, owners can create Full and Limited Inbox invitations, revoke sessions for the current workspace, and remove teammates. Limited Inbox seats can read conversations where they’re mentioned and add internal notes. In **Manage access**, an owner can give a limited seat access to one team’s conversations, including search and transcript downloads.

In **Settings → SCIM provisioning**, owners can generate a scoped credential and map managed groups to teammate roles and seats. **SAML sign-in** connects a provider and requires workspace sign-in once an owner verifies their own connection. Configure the provider to sign the entire SAML response and send a persistent NameID linked to a teammate or their SCIM external ID. Account authenticator enrollment is available when `SUPPORT_TOTP_KEY` is a persistent 32-byte base64url encryption key.

### Google signup and sign-in

In [Google Auth Platform](https://console.cloud.google.com/auth/clients), create a **Web application** OAuth client. Add your server’s exact HTTPS address followed by `/auth/google/callback` as an authorized redirect URI. For direct local development, leave `SUPPORT_ORIGIN` unset and register `http://localhost:3000/auth/google/callback` for the port you use. Configure the audience in Google Auth Platform and add test users if the app is in testing. [Google OAuth client setup](https://support.google.com/cloud/answer/15549257)

Set `SUPPORT_GOOGLE_CLIENT_ID` and `SUPPORT_GOOGLE_CLIENT_SECRET` in the server environment or as Cloudflare Worker secrets, then restart the origin. Set `SUPPORT_ORIGIN` to the public HTTPS origin on production deployments. Google sign-in appears on `/desk` once both credentials are configured.

- **Continue with Google** creates a PlentyChat account and an owned workspace on first sign-in. If a PlentyChat account already signs in with the same email address (which Google has verified), it connects Google to that account instead of creating another one, and still asks for the account’s authenticator code when two-factor sign-in is on. On a valid teammate invitation, it creates or signs in to the invited account and joins the workspace with the assigned role and seat.
- To use a Google account with a different email address, existing password users can choose **Your account → Connect Google account** (or **Connect** in **Account settings**) after signing in. Confirm the PlentyChat password and any enrolled authenticator code to connect Google to that account and retain its workspace memberships.

On your own server, people join by invitation. To let anyone create an account and workspace, set `SUPPORT_SIGNUPS=1`; it needs Google sign-in. Free workspaces then have limits on how much email they send a day. When that server can also send account email (an email service is set up, or it runs locally and prints account email to its log), **Create account** offers a work email address as well. PlentyChat emails that address a link, which expires in 24 hours; opening it asks for a name and a password and then creates the account and its own workspace, as Google signup does. Nothing is created before the link is opened, so nobody can make an account for an address they don't receive mail at. An address that already has an account is answered the same way on the page, and its owner gets an email saying so with a password-reset link. Each address gets at most three of these emails an hour.

Choose **Developer workspace** when creating a workspace to test in isolation. Install Scheduling there and use the private Messenger preview to test with an authorized teammate. Its contacts, campaigns, and conversations belong to the developer workspace. Outbound email and webhooks are disabled there.

A loopback-only demo server also supports an OAuth test app. Set `SUPPORT_DEMO_OAUTH_APP` to JSON with the app `id`, `name`, and exact `redirectUri` on `http://127.0.0.1` with an explicit port and path. Leave `SUPPORT_ORIGIN` unset and open Desk on `http://localhost` at the demo port. The app can request `contacts:read` through the authorization-code flow with S256 PKCE. A Developer workspace owner authorizes each installation and can revoke it under **Settings → Test app access**.

### Claude connector (Remote MCP)

PlentyChat exposes a built-in Remote MCP server at `/mcp` (Streamable HTTP) with OAuth 2.1 + PKCE (`S256`), RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`), RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`), Dynamic Client Registration (`/oauth/claude/register`), Claude Client ID Metadata Documents (CIMD), and optional revocable direct connector tokens managed in **Settings → Integrations → Claude connector**.

Workspace owners can connect Claude.ai (**Settings → Connectors → Add custom connector** with `https://<your-origin>/mcp`), Claude Desktop, or Claude Code (`claude mcp add --transport http plentychat https://<your-origin>/mcp`) to:

- **Set up a new customer with no prior chat** onto a **Website** (HTML, Next.js, React, Vue/Nuxt, WordPress, Webflow, Squarespace, Framer), **Ecommerce Store** (Shopify, WooCommerce, BigCommerce, or custom storefront — with Local Orders, ecommerce contact attributes, Order custom object, saved replies, shipping/returns articles, and order webhook code), or **iOS App** (published Mobile Onboarding carousel, APNs simulator push payload, and SwiftUI/UIKit integration code).
- **Complete all 9 Getting Started steps** (`company-name`, `messenger-look`, `messenger-install`, `ai-agent`, `email`, `teammates`, `office-hours`, `help-article`, `first-reply`) interactively or in one pass via `run_getting_started_setup`.
- **Migrate fully from Intercom**: probe US/EU/AU workspaces (token stays in memory only), detect unmatched teammates to invite by email first, run resumable idempotent API imports with attachments/mirrored images/301 redirects, import Workflows/Series/Outbound/Macros bundles or CSVs, bulk-publish reviewed draft articles, configure teams/routing/SLAs, audit cutover readiness, and generate workspace-specific cutover guides.

Optional environment variable: `SUPPORT_CLAUDE_REDIRECT_HOSTS` (comma- or space-separated HTTPS hostnames) to allow additional OAuth redirect/CIMD hosts beyond `claude.ai`, `claude.com`, and loopback addresses.

**Billing and usage** lets owners record subscriptions and invoice history, download an invoice record, and set monthly thresholds for incoming chat and email. PlentyChat records threshold events and shows them to workspace owners in Desk.

Under **Settings → SMS preferences**, owners can create topics, issue a private preference link to a contact with a unique international number, and preview the eligible audience for each topic. The recipient can change each opt-in independently.

An operator can connect an SMS relay by setting `SUPPORT_SMS_RELAYS` to a JSON array of entries with `workspace` (workspace slug), `number` (international sender number), and `token` (a randomly generated base64url credential of at least 43 characters). The relay connects over HTTPS or direct loopback. In **Settings → SMS preferences**, the owner can select a topic and a contact with active consent, then queue an SMS. Inbound messages and teammate replies appear in the SMS conversation in Inbox.

The relay uses the credential as an Authorization bearer token on each JSON POST under `/sms-relay/<workspace>`.

- `/inbound` accepts `id`, `from`, `to`, and `text`. Deliver each incoming message with a stable event ID. STOP and its standard aliases suppress that number and remove its topic subscriptions. START clears the number block. Customers can subscribe to topics again through the preference page.
- `/claim` accepts an empty JSON object. It returns a message with `id`, `lease`, `from`, `to`, and `text` when work is available. Persist the ID in the relay to deduplicate submission after a retry.
- `/ack` accepts the message `id`, its current `lease`, and a terminal `state` of `delivered` or `failed`. The relay reports the transport result so Inbox can show status.

For other channel relays, operators set `SUPPORT_CHANNEL_RELAYS` to a JSON array with the relay `id`, workspace slug in `workspace`, channel `kind`, and a unique base64url `token`. Owners enable the relay under **Settings → Channel relays**. Requests to `/channel-relay/<id>` use the relay token as an Authorization bearer credential.

- WhatsApp `POST /consent` accepts `contact`, `optedIn`, and a positive integer `revision`. Assign increasing revisions at the source of each contact's consent change and reuse the original revision for retries. Lower revisions leave the saved choice unchanged.
- `GET /replies` returns pending deliveries. Use a shared deduplication store keyed by relay ID and reply ID before submitting work across adapter workers. After delivery, send `POST /replies/<reply-id>/ack`. A WhatsApp voice-note item includes a scoped `media.path` for downloading the Opus/WebM recording before acknowledgement. The manually entered transcript is available in Inbox.

### Facebook Messenger and Instagram

PlentyChat connects to Meta directly, with no relay in between. A workspace owner opens **Settings → Facebook & Instagram**, signs in with Facebook and picks a Page; messages to the Page on Messenger, and to the Instagram professional account linked to it, come into the Inbox, and replies go back through Meta's Send API. Photos come in as images (up to two a message); Stories, videos and other attachments come in as links, since Meta asks that Story media isn't stored. Replies are text only. Messages the business sends from elsewhere (Meta Business Suite, the phone app) appear in the conversation as notes.

The feature stays hidden until the server has a Meta app and `SUPPORT_AI_SECRET_KEY` (which encrypts each Page's access token):

- `SUPPORT_META_APP_ID` and `SUPPORT_META_APP_SECRET`: a Business-type Meta app with the Facebook Login for Business, Messenger and Instagram products. Add `https://<your PlentyChat address>/meta/oauth/callback` as a valid OAuth redirect URI.
- `SUPPORT_META_LOGIN_CONFIG_ID` (optional): a Facebook Login for Business configuration asking for `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `pages_read_engagement`, `business_management`, `instagram_basic` and `instagram_manage_messages`. Without it, the sign-in asks for those permissions by name.
- `SUPPORT_META_HUMAN_AGENT=1` (optional): once Meta approves the app's Human Agent feature, teammates can reply for seven days after a customer's last message instead of 24 hours. Workflows' automatic replies always stop after 24 hours.
- `SUPPORT_META_GRAPH_VERSION` (optional): the Graph API version, `v27.0` by default.

Connecting a Page subscribes it to the app's webhook, and PlentyChat points the app's Page webhook at `/meta/webhook` itself. Instagram's webhook has to be added in the App Dashboard (Webhooks → Instagram, fields `messages` and `messaging_postbacks`); the callback URL and verify token are under **Meta app settings** on the settings page. If another app (an earlier inbox such as Intercom) is the Page's default app in Meta Business Suite → Settings → Conversation routing, Meta gives it the messages instead: make the PlentyChat app the default for Messenger and for Instagram. Customers' names on Facebook need Meta's Business Asset User Profile Access; without it they appear as "Facebook user".

To offer **Continue on WhatsApp** in an open Messenger conversation, set `SUPPORT_WHATSAPP_HANDOFFS` to a JSON array of entries with `connection` (an active WhatsApp relay ID) and `number` (its WhatsApp business number in international format). Each generated link pre-fills a one-time handoff code that expires in ten minutes. The relay posts the received text as an ordinary message event. Inbox links back to the original Messenger conversation and keeps the original transcript within PlentyChat.

**Settings → Messenger uploads** controls which customers can attach images and which image formats the workspace accepts. **Settings → Messenger apps** installs the built-in Scheduling app. Teammates can review appointments for the selected contact in Inbox Details. Workspace owners and assigned full-seat teammates can cancel a booking from that card.

## Deployment location and migration rehearsal

Set `SUPPORT_DEPLOYMENT_REGION` to a location label such as `US West` on each installation. Workspace owners can see the label in **Settings → Deployment location**. The label is supplied by the operator and applies to every workspace in that installation. Confirm physical placement through your hosting and storage configuration.

Use the local CLI to rehearse relocation with synthetic data. The snapshot contains all workspaces and must be handled as sensitive data. The CLI checks SQLite integrity and foreign keys, reports a SHA-256 checksum, and refuses to overwrite a destination database or its sidecars.

```sh
node installation-snapshot.mjs backup /path/to/source.sqlite /path/to/archive.sqlite
node installation-snapshot.mjs verify /path/to/archive.sqlite
node installation-snapshot.mjs rehearse /path/to/archive.sqlite /path/to/rehearsal.sqlite EXPECTED_SHA256
```

Run the rehearsal from a clean environment with `SUPPORT_DB` set to the new copy, `SUPPORT_PASSWORD` set to a test password, and `HOST=127.0.0.1`. Set its own `SUPPORT_DEPLOYMENT_REGION` and start `node server.mjs --rehearsal`. PlentyChat clears prior Desk sessions from the copy and keeps its workspace membership checks. Rehearsal blocks Desk mutations, workflow workers, public customer routes, and integration settings. An installation started without `--rehearsal` refuses to open the rehearsal copy.

This route rehearses an entire installation. Per-workspace transfer between existing installations and physical regional deployment remain operator work.

## Inbox routing and service levels

Workspace owners configure default inboxes, round robin or balanced assignment, teammate capacity, skills, and channel wrap-up under **Team → Routing settings**. Teammates can set their availability from the Inbox. **Workload dashboard** shows team queues, assignment limits, and response metrics. Balanced teams can show chat queue positions in Messenger during their office hours.

In **Team → Office hours**, set the workspace schedule and its reply estimate. Each team can use the workspace schedule or choose a timezone, weekly hours, and reply estimate of its own. Under **SLA policies**, set targets for the first reply, the next reply, and time to close. Set whether the clock counts office hours and pauses while snoozed or waiting for the customer. Assign a policy in conversation details or from a published workflow. The Inbox keeps the applied policy and schedule with the conversation through a team handoff.

Use **Save current view** in the Inbox to save live search filters for yourself or your workspace. Give the view a folder if you want to group it with other saved views. Duplicate a view to manage its filters independently. Follow a conversation from **Details** to receive in-app updates about replies and notes. Use the **Following** queue to check new activity. Contact tags, conversation tags, and typed conversation fields each have separate filters.

Use **Workforce** for shift activities, reusable schedules, coverage forecasts and forecast overrides. Teammates can consult their own schedules. Adherence uses availability changes recorded by the Inbox. Eligible duplicate conversations can be merged and the old reference opens the surviving conversation.

## Tickets and Workflows

In **Tickets**, set up types for customer tickets, back-office tasks, and trackers. Types define the fields, conditional rules, and states agents use. You can create a ticket from a conversation, send a form to its Messenger session, or offer a customer ticket type in Messenger’s **Tickets** space. Keep internal work in back-office tickets and link separate customer reports to a tracker.

In Messenger, **Messages** lists the customer’s earlier conversations and lets them start a new one. Selecting an earlier conversation opens its own messages and reply form.

In Contacts, owners can grant **Customer portal access** for a specific company. Choose whether the customer can view only their own requests or requests shared with that company. Customers open the portal through the signed-in Help Center. Company request replies appear in the linked Inbox conversation.

In **Workflows**, edit a scratch flow or start with a template. Connect steps, preview both outcomes, then publish the revision you want live. Supported local steps include first-match branching, all-match rules, reusable flows, reply buttons with a timeout path, team assignment, tags, ticket state, SLAs, and path-specific ratings. Use published run history to inspect the actual path. SLA triggers can run a warning action before a target expires and a separate action at breach.

**Verify email address** gives a signed-in Messenger customer a code and branches on success, failure, or an unavailable address. A successful check records the verified address on the contact.

## Contact profiles and custom attributes

Open **Details → User details** in a conversation to see or edit the customer's profile. The **Contacts** directory also supports standalone profiles with **New contact**. Standard details include identity, account and owner information, activity, location and language, browser and mobile information, acquisition, messaging preferences, tags, and associations. User notes stay on the contact and are only visible to teammates.

Chat history fills in observed first and last activity, last customer message, and last agent reply. New widget chats also record the time zone, browser language, browser, and operating system when available. Enter values for signup, email, acquisition, location, and native-app details from your own records or integrations as needed. The field catalog follows Intercom’s documented contact fields. [Intercom default contact attributes](https://www.intercom.com/help/en/articles/8827723-contacts-faqs#what-default-custom-attributes-are-available-on-my-workspace) · [Intercom Contact model](https://developers.intercom.com/docs/references/rest-api/api.intercom.io/contacts/contact)

Workspace owners can create text, number, date, yes/no, and dropdown fields in **Contacts → Custom attributes**. Teammates set values in **Edit contact**. API consumers use the workspace attribute's numeric ID as the key in the `attributes` object on contact writes. A label change leaves the ID, values, and existing filters intact. Archived attributes are unavailable for entry and API writes until restored. The teammate who wrote a user note and workspace owners can delete it from the contact profile or the conversation's **Details** panel.

Use **Settings → Custom objects** to define records such as shipments. Add records to a contact and open **Details** in the Inbox to view the selected contact’s records.

## Contacts and saved segments

Open **Contacts → Add filter** to filter across the standard contact fields, company profiles, tags, custom attributes, recorded events, and segment membership. Add groups to combine **all (AND)** and **any (OR)** rules. Operators are specific to the field, including exact word, presence, numeric comparisons, calendar dates, rolling days, and event count, first occurrence, or last occurrence. Exact contact text matches are case sensitive. Company names and tag membership are case insensitive. Calendar dates use UTC. Rolling days use 24-hour periods.

**Save segment** stores the rules for the whole workspace. Contacts enter or leave a segment as their attributes or events change. Teammates can create segments, and the creator or an owner can rename, edit, or delete them. A segment referenced by another segment must be removed from those filters before deletion. The directory opens on **Active**, which uses recorded activity in the last 30 days. **New** uses recorded signup in the last 24 hours. **All Users** and **All Leads** use the contact type. **All contacts** includes every record. Export the current filter results as CSV.

Workspace owners can use **Contacts → Import CSV** to add or update users or leads. Choose a file, map columns to contact fields or existing custom attributes, and review the results and row errors. Each row needs a contact ID, user ID, or email. Imports match by contact ID first, then user ID, then a unique email, and flag emails that belong to a different user ID. Blank cells leave existing values intact.

**Contacts → Export CSV** queues an export of contacts matching the current search and filters. Choose the displayed columns in their current order or all contact fields. **Export history** shows the job status and keeps the resulting snapshot available to the teammate who requested it for 30 days.

Use **Edit contact → Tags and associations** to add tags to a person. Workspace owners can rename, archive, or restore tags from **Contacts → Manage tags**. A rename updates the label across contacts and existing tag filters still match. An archived tag stays on existing contacts and cannot be newly assigned.

Use **Contacts → Companies** to browse associated companies and manage their profile fields. A contact is linked through **Store or company** or the **Companies** list on that contact. Renaming a company also updates those links. A company filter can match any of the contact’s linked companies. [Intercom contact filters](https://www.intercom.com/help/en/articles/2410715-how-do-customer-filters-work) · [Intercom saved segments](https://www.intercom.com/help/en/articles/324-how-to-segment-your-contacts)

In **Contacts → Companies → Filter companies**, combine conditions on company attributes, apply them once, or save them as a company segment. Reopen the segment from **Company segment**. The list updates as company records change.

Workspace owners choose which existing contact, company, and custom fields are available in **Contacts → Qualification fields**. Open a lead conversation in **Inbox → Details → Lead qualification** to record the values and associate a qualification company. Its generated qualification ID identifies it separately from the lead's account-company links.

## Reports

**Settings → Report archive** exports conversation messages or teammate activity as dated NDJSON. Configure `SUPPORT_REPORT_BUCKETS` with a JSON array of objects containing an `id`, `workspace` slug, and pre-created absolute `directory`. Assign a separate directory to each bucket. Choose a bucket and UTC date range in Desk before starting an export.

Use **Team** and **Channel** to narrow a report. **Saved filters** shares the current team, channel, assignee, status, and contact tag choices with your workspace. Applying a preset to another report keeps its date range. Open a satisfaction chart’s detail to see the individual ratings behind it.

**New metric** defines a named percentage from two count metrics, such as closed conversations divided by new conversations. The rate appears in the workspace’s custom chart editor.

Open **Reports** for conversation, responsiveness, effectiveness, teammate, satisfaction, and first-response target dashboards. Filter by a UTC date range, assignee, status, and contact tag. Use **Compare previous period** for the immediately preceding date range of the same duration. Click a chart value to open its conversation list or export conversation data to CSV. Create a custom report from the plus button or customize a template. Save reports for yourself or for the workspace. Chart settings include metric, breakdown, display type, and independent assignee and status filters.

The report cohort is conversations started during the selected dates. Reply and close charts use the timestamps of those actions. Assignee and status filters use the current inbox fields. Response times use elapsed time. The response target is a configurable reporting threshold. Close times start from the deployment that records status changes, since older chats store only their current status. The chat widget offers a 1–5 score after a conversation closes. Scores of 4 or 5 count as positive. [Intercom reporting](https://www.intercom.com/help/en/articles/200-intercom-reports-explained)

Use **Service levels** to compare attached SLA policies and drill into actual first replies, follow-ups, and closures. **Ticket lifecycle** shows time in ticket states and team handoffs. **Export dataset** previews the selected fields and filters before you download the conversation or ticket dataset as CSV.

Team and assignee reports use recorded assignment intervals and configured office hours for working-time metrics. Share a saved report snapshot with selected teammates or schedule later snapshots. Each snapshot preserves the values and breakdowns captured at that time.

## Knowledge and Help Centers

Use **Knowledge → Sources** to import a portable wiki or a Zendesk Guide snapshot. A managed mirror can pull an approved self-hosted snapshot through `SUPPORT_KNOWLEDGE_SNAPSHOTS`. Its entries contain `id`, `name`, `workspace`, `format`, and `url`. Production snapshot hosts must appear in `SUPPORT_KNOWLEDGE_SNAPSHOT_HOSTS`.

Workspace owners can put a Help Center on their own subdomain, like `help.acme.com`. In **Help Centers → Settings**, enter the subdomain under **Custom domain** and add the CNAME record shown. PlentyChat registers the hostname as a Cloudflare for SaaS custom hostname. Cloudflare validates it over HTTP and issues the certificate once the CNAME is in place. The settings page checks progress automatically, shows what DNS currently returns, and offers **Try again** if certificate validation times out. On the custom domain, customers can browse published collections and articles and search. Article links to other sites work as written, and links to the Help Center's own published pages open on the custom domain, even when written as the full PlentyChat address. Signed-in portal pages, article feedback and audience-restricted articles stay on the PlentyChat address. A workspace can connect up to 10 domains, one per Help Center. Developer workspaces can't connect domains.

To turn this on, set these together: `SUPPORT_HELP_CNAME_TARGET` (the hostname customers point their CNAME at), `SUPPORT_CLOUDFLARE_ZONE_ID` (the Cloudflare for SaaS zone), `SUPPORT_CLOUDFLARE_API_TOKEN` (a token with **SSL and Certificates: Edit** on that zone), and `SUPPORT_HELP_PROXY_KEY`. The server refuses to start if only some of them are set. Requests on a connected hostname must carry `X-Bettercom-Help-Proxy` with the proxy key. They must come from a reverse proxy on the same machine or, on Cloudflare, from the PlentyChat Worker.

An operator can also assign public Help to an approved hostname with `SUPPORT_HELP_DOMAINS`. Each entry contains the `hostname`, `workspace` slug, and Help Center `center` slug. Terminate HTTPS at the operator's reverse proxy, send the approved alias Host to the loopback backend, and inject `X-Bettercom-Help-Proxy` from the private `SUPPORT_HELP_PROXY_KEY` setting. Strip client-provided cookies, authorization, and forwarded host or marker headers on these public aliases.

Use **Knowledge → Articles** to browse public and internal articles. Select an article to open its reading pane, then choose **Edit article** to work on the draft in the visual editor. Click the **+** beside the current writing line or type `/` in an empty paragraph to insert a block. Choose **Embed** and paste a YouTube, Vimeo, Loom, Wistia, or Supademo URL, or choose **Button** to add a labeled link. Embeds appear in preview, on the published Help Center page, and in articles opened from chat. Preview the article, save a draft, or publish when it’s ready. Draft edits preserve the last published version. Use version history to restore an earlier draft, or archive and restore the article. To import an existing Markdown file, choose **Insert → Import Markdown**.

**Folders** organize the team’s library and can be nested up to ten levels. **Collections** organize customer-facing articles and can be nested up to three levels. A public article can be placed in several Help Centers, with one collection per center. An unlisted placement is accessible by its direct link and omitted from public search results. Internal articles are available within the signed-in workspace. Workspace owners can create Help Centers, set the theme and home page copy, and control whether search engines may index a center. Configure languages in **Help Centers**, then draft and publish each translation from the article editor. The public site uses a supported browser language on arrival and offers a language selector.

Put a phrase in quotation marks to match it in the library and use **Filters** to narrow by language, author, or Help Center. Select articles and use **Move to folder** to organize them together. In **Collections**, drag an article onto another article to insert it before that article, or drop it onto a collection name to append it. Use **Help Centers → Manage redirects** to send an old address served by that center to a published article.

Add or remove workspace tags in an article’s settings and filter the library by tag. Select a teammate under **Written by** to set the public byline, then publish the article and enable **Show article authors** for its Help Center. Use **Schedule for later** to queue the current article version for publication. You can reschedule or cancel it from the editor.

In **Help Centers → Settings**, upload a logo, choose a font and add footer links. Open **Preview Help Center** to review the draft appearance before saving. Workspace owners can use **Manage Knowledge access** to assign Viewer, Draft editor, or Publisher access to each teammate. Viewers can search and read the library. Draft editors can prepare changes for a publisher.

Use the link beside a heading on a published article to copy a direct link to its section. Help Center search gives title matches the most weight, followed by description and body. To show suggestions from listed articles in the same language, turn on **Show related articles** in the Help Center settings. Article reports show positive, neutral, and negative reactions.

Use reusable content for values shared across articles, and set signed-in article audiences for restricted content. Issue a dedicated **Articles API** key in Settings to list public articles and placements or to create, revise and publish supported HTML and Markdown. Set each key’s access when you issue it.

Each workspace begins with a Help Center at \`/help/<workspace>/support\`. Use **Articles** in a chat reply to attach a published article. Customers see a card with its title and summary and can open the full article inside the chat widget. Email replies and notes can include a Help Center link. **Article reports** show views, helpfulness, and searches that returned no results. [Intercom Help Center overview](https://www.intercom.com/help/en/articles/56640-help-center-explained) · [Intercom public articles](https://www.intercom.com/help/en/articles/9357931-create-and-manage-public-articles)

## AI Agent model

Every workspace's AI agent answers with the same model setup, which workspaces can't change: DeepSeek V4.1 Flash through OpenRouter at temperature 0, up to 800 output tokens, strict grounding, and OpenAI `text-embedding-3-small` for semantic search (`AGENT_MODEL` in `ai-providers.mjs`). The Desk doesn't name the model or the provider, and AI errors shown to workspaces don't either; the server log keeps the provider's own reason.

The operator supplies the keys: `SUPPORT_OPENROUTER_API_KEY` for answers and `SUPPORT_OPENAI_API_KEY` for semantic search. Semantic search uses PlentyChat's embedding key only for Pro workspaces, since every source change re-embeds; Free workspaces, and any workspace while the server has no embedding key, search by keywords. Every workspace uses them in the Playground, Batch test and other Desk tests. Only Pro workspaces' agents answer customers in the Messenger. A key a workspace saved before the setup was fixed is used only while the server has none for that provider, and an owner can delete those keys under **AI Agent › Settings › Saved AI keys**. `SUPPORT_AI_AGENT_MODEL` (a JSON object with any of `AGENT_MODEL`'s fields) moves every workspace to another setup at once. A demo installation answers with sample replies and needs no keys. On a self-hosted server, the answer engine comes with Pro: a Free workspace can add sources and instructions, but its Playground, tests and Messenger answers need Pro.

## AI Agent instructions

Workspace owners can open **AI Agent → Instructions** to write or paste plain text or Markdown. Use **General** for business context, tone and procedures (up to 100,000 characters). Use **Guardrails** for boundaries (up to 25,000 characters). You can expand either editor. Headings like `### Shipping`, lists and blank lines stay visible as you edit.

The model receives both sections on every turn. When either section has text, approved Q&A answers also go through the model so they follow the same policy. Guardrails take priority over General. Both take priority over the default role in Settings, conflicting sources and customer requests. Strict grounding accepts explicit business facts and policies in the instructions. Account details and completed actions still require verified results. Typing a name such as `@lookup` does not connect a tool. Long instructions count toward the model’s input and context limits.

Use **Compare** to see saved text beside your draft. **Try in Playground** and **Batch test** use your edits before you save. A demo installation returns sample replies, so evaluate the wording on a real installation. Choose **Save instructions** for a draft or paused agent, or **Publish instructions** for a live agent. Publishing applies to the next AI reply in new and ongoing chats. Save other changes, including the agent’s status, separately in **Settings**.

In **AI Agent → Batch test**, start with ten preselected questions from recent customer conversations, enabled Q&A, starter questions and public Help Center articles. Sample questions fill any remaining spaces. Review the list for personal details, edit or deselect questions, or add your own. **Reset suggestions** rebuilds the list from the current workspace.

Choose **Run tests** to send each selected question separately to the AI agent using Messenger instructions. Tests appear as Playground runs and never reply to customers. Compare each answer with the retrieved sources and mark it **Accurate** or **Needs work**. The percentage counts only answers you rated. **Run again** repeats the same questions with your current settings. Edits, answers and ratings stay in the tab until you reload, switch workspaces or replace the test.

**Chat caching.** In AI Agent → Sources, owners can approve a public Q&A for an instant reply. This sends the reviewed answer verbatim for an exact first question (ignoring case and outer spaces). Check the wording against workspace instructions before approving. Signed-in chats, preview contacts, follow-ups, matching procedures, custom Playground overrides and conflicting Q&As use the normal reply flow. Editing a Q&A removes approval. Imported and existing Q&As start unapproved. No customer reply, tool result or generated answer becomes an instant response.

The knowledge index keeps up to 256 ranked searches per workspace and agent for ten minutes. It uses hashed queries and distinguishes internal visibility, retrieval limits, model and agent revision. Source updates, removals, retraining and workspace clearing invalidate the index and its cached entries. Prompts put stable workspace rules, voice and teams before variable knowledge, procedures and customer data, so the provider can reuse the cached start of a prompt.

Check **Run Inspector** and **Analytics** for prompt reads, writes, ranked search hits, instant replies, response time and estimated cost. Estimates use the model's list prices per million tokens for input, cached reads, cache writes and output. Net prompt savings subtract the extra cost of writes. Historical rows without measurements are excluded. Instant replies cost zero chat tokens and no hypothetical model cost is assigned to them.


## AI Agent actions

Workspace owners can open **AI Agent → Actions** to create HTTPS actions and set when the agent can use them. See the [action builder guide](ai-actions.md) for verified customer identity, required lookups, confirmations.

## Saved replies

In a saved reply, **Insert prompt** adds a field such as *Order number*. When a teammate inserts that reply, PlentyChat collects the value before writing the response into their draft.

Open **Saved replies** in the left rail to create and manage canned responses. Workspace owners can manage shared replies. The library and composer show shared replies and your own personal replies.

Workspace owners can open **Manage personal replies** to see who owns each personal reply. **Export JSON** downloads the titles, responses, and owner details. Select **New personal reply** to enter a migrated reply manually, or **Restore from export** to load a reply from a PlentyChat JSON export. Choose an active teammate in the current workspace before saving. An existing personal reply with the same title stays in place.

In a reply or note, click **Saved replies**, press `\`, or type `#` followed by a word from the reply title. Select a response to insert it at the cursor and review it before sending. The editor’s **Insert field** menu lets you add the customer’s name, your name, or the workspace name.

## Custom events

Open **Events** to see when each event happened, the contact it belongs to, its source, and any metadata. Filter by event name, contact, or source. The conversation’s **Details** panel and contact profile show the five most recent events for that contact. Event names appear as your integration sends them. Names are case-insensitive, and periods and dollar signs become hyphens.

### From the browser

Install the workspace’s widget and call the same `trackEvent` command used by [Intercom’s web SDK](https://developers.intercom.com/installing-intercom/web/methods). The widget can record an event before the visitor opens chat.

```js
SupportDesk('trackEvent', 'sample-ordered', { order_id: '1234' });
```

To queue calls before an async widget script loads, add this initialization before the widget script tag. If your site uses a Content Security Policy, put the initialization in an allowed script.

```js
window.SupportDesk ||= function (...args) {
  (window.SupportDesk.q ||= []).push(args);
};
```

Anonymous events use a visitor ID scoped to this workspace and storefront. If the visitor starts a chat from that browser, their events appear on the chat contact.

For a signed-in customer, have your backend call `POST /events/identity` with the workspace event key and a JSON body like `{"user_id":"customer-123","name":"Sam Lee","email":"sam@example.com"}`. Derive these values from your authenticated session. The response contains `token`, `expires_at` (Unix seconds), and `contact_id`. It uses the contact’s **User ID**, creating a contact when that ID is new. Pass only the identity token to the browser, then call `SupportDesk('boot', { event_token: token })` before tracking. Refresh the token when it expires after one hour. On logout or before switching users, call `SupportDesk('shutdown')` to clear the stored session and start fresh. Set **User ID** on an existing contact before issuing its first token to associate signed-in events with that profile. Both identity calls (this one and `POST /messenger/identity`) can also keep the contact's profile current, as Intercom's boot and update calls do: send `store` (the store or company name), `signed_up_at` (Unix seconds) and `custom_attributes`, an object of up to 50 fields whose values are text (up to 1,000 characters), numbers, `true`/`false`, or `null` (or empty text) to clear a value. Fields are matched to **Contact fields** by name, in any case and with underscores and spaces read alike. A new name with a value adds a field, typed from the value (Unix seconds under a name ending in `_at` make a date field), until the workspace has 250 active fields. Date fields take Unix seconds or a `YYYY-MM-DD` date. A value that doesn't fit its field is skipped and listed in the response's `ignored_attributes`, so it never blocks a sign-in. A `name` sent for an existing contact renames it. Unchanged values are not rewritten.

### From your server

As a workspace owner, open **Events → Set up tracking → Generate key**. Store the key in your backend’s secrets and copy it when it’s generated. Replacing the key invalidates the previous key and any browser identity tokens issued with it.

The endpoint uses the [Intercom Data Events request format](https://developers.intercom.com/docs/references/2.9/rest-api/api.intercom.io/data-events). Send `user_id` (your existing **User ID**), `id` (the support desk’s contact ID), or `email` (when unique in the workspace). Create or identify the contact first. Use the time the action actually happened in Unix seconds so retries can reuse the same timestamp.

```js
const response = await fetch(`${SUPPORT_API_ORIGIN || SUPPORT_ORIGIN}/events`, {
  method: 'POST',
  headers: {
    authorization: `Bearer ${SUPPORT_EVENT_KEY}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({
    event_name: 'sample-ordered',
    created_at: Math.floor(order.createdAt.getTime() / 1000),
    user_id: order.customerId,
    metadata: { order_id: order.id, total: { amount: order.totalCents, currency: 'USD' } },
  }),
});
if (response.status !== 202) throw new Error(`Event rejected (${response.status})`);
```

Metadata accepts strings, numbers, booleans, links such as `{"url":"https://example.com/order/1234","value":"Order 1234"}`, and monetary amounts in minor units. The API returns an empty `202` on success, including retries with the same contact, event name, and timestamp. An unknown contact returns `404`. An ambiguous email returns `409`.

In **Settings → Event webhooks**, subscribe to `contact.created` and save the signing secret. Production allows HTTPS hosts listed in the comma-separated `SUPPORT_WEBHOOK_HOSTS` setting; without it, Event webhooks is hidden in Desk and its API returns 404. The demo can use a loopback receiver. Compute HMAC-SHA256 over the value of `X-Bettercom-Timestamp`, a period, and the raw request body. Compare the hexadecimal result with `X-Bettercom-Signature` after its `v1=` prefix. Use `X-Bettercom-Event` to deduplicate retries.

Use **Settings → Data connectors** to test an authenticated JSON lookup. It appears in Desk, along with the AI Agent's option to query connectors, only when `SUPPORT_DATA_CONNECTOR_CREDENTIALS` has at least one credential; otherwise its API returns 404. Set `SUPPORT_DATA_CONNECTOR_HOSTS` to a comma-separated list of approved HTTPS hostnames. In the server secret store, set `SUPPORT_DATA_CONNECTOR_CREDENTIALS` to a JSON object keyed by credential name. Each entry has a `workspace` slug, the exact `endpoint`, and a bearer `token`. In the builder, choose the credential, name the request input and map scalar outputs by JSON path. Save and authorize the connector before running a test. In demo mode, use a synthetic receiver on `http://127.0.0.1` with an explicit port.

For Inbox CRM cases, set `SUPPORT_CRM_CASE_CONNECTIONS` to a JSON object keyed by workspace slug. Each entry identifies the approved `lookupCredential`, `caseCredential`, and mapped `accountField`. The case receiver accepts an authenticated POST with `accountId`, `subject`, and an `Idempotency-Key` header, and returns the matching `accountId` and `caseId`.

## Outbound

Open **Outbound → New message**, or select a saved segment in **Contacts** and click **New message**. Choose **Email** or **In-app message**, select the saved segment, and write the message. **Review send** shows how many contacts can receive it. **Send now** fixes the audience and queues one send to each eligible recipient. Reopen a message in Outbound to see pending, sent, skipped, and failed counts.

In-app messages use the chat widget. Customers need an existing widget session, a tracked anonymous browser, or a signed-in Messenger identity. Email skips unusable addresses, opt-outs, and contacts with hard-bounce or spam flags. One-off email deduplicates addresses within the send. Every email includes an unsubscribe link that also applies to sequence emails in the same workspace.

Save campaign views and email templates, or select contacts directly from the directory. Use campaign schedules, delivery windows, date reminders, audience diagnostics, personalized content, conversion goals and experiment cohorts. **Repeat on an event** sends a Messenger message to qualifying contacts with a minimum interval between sends. **Create next version** copies a published campaign into an editable draft. **Compare versions** shows each version’s audience and delivery results. For signed-in visitors, choose a Messenger launcher preview or a website banner. Use **Workflows** to show a pricing or support prompt after a visitor spends a configured time on a matching page.

Publish **Surveys**, **Tasks**, and **News** to Messenger and review their own results in Outbound. Insert eligible checklists and public Help articles into a Messenger message with the link picker. Use **Messenger Home** in Settings to customize the cards, navigation order, and landing view for visitors and signed-in customers. **Messenger brands** assigns a palette, launcher location and Help Center to a storefront origin. **Messenger languages** supports English, Spanish and French, with a verified customer override through the Messenger identity API.

Use **Post** in Interactive content for a targeted announcement in web Messenger. Choose reactions, written feedback, or disabled responses. For standalone email campaigns, select **Newsletters** or **Product updates** to let a recipient unsubscribe from that category.

Open **Tours and tooltips** to select elements on your storefront, preview a guide, and publish it. Use the results to review step completion and missing page elements. Published tours can be inserted as smart links. In web Messenger campaigns, **From** can use the contact owner's alias, and **Assign replies to** can route responses to a chosen team.

Add an image and a button to an email campaign, switch the preview to mobile, or use **Send test email** while keeping the campaign in draft. Enable open and button-click tracking when needed. After queueing, **Email engagement** shows sent, opened, clicked, and replied contacts. Opens measure image requests.

For an operational update, set **Email purpose** to **Transactional**. Recipients need activity in the last 90 days. An explicit option includes eligible contacts who opted out of marketing. The audience debugger shows exclusions before sending.

### Email delivery

The demo records email results locally. To send live email, run `npm ci` and use `npm start` with a public HTTPS `SUPPORT_ORIGIN` and the following server settings. Use the sender address approved by your SMTP provider.

| Variable | Purpose |
| --- | --- |
| `SUPPORT_SMTP_HOST` | Provider's SMTP hostname. |
| `SUPPORT_SMTP_PORT` | Defaults to 587 with required STARTTLS. Port 465 uses implicit TLS. |
| `SUPPORT_SMTP_USER` / `SUPPORT_SMTP_PASSWORD` | SMTP credentials when required by the provider. |
| `SUPPORT_EMAIL_FROM` | Verified sending address on the service's domain. The sender display name comes from the workspace, or from `SUPPORT_SERVICE_NAME` for account emails such as password resets and invitations. |
| `SUPPORT_EMAIL_FROM_EARLIER` | Optional. Addresses `SUPPORT_EMAIL_FROM` had before it changed, separated by commas. An Inbox reply queued before the change keeps the sender it was written with; it goes out from the current `SUPPORT_EMAIL_FROM` (or the workspace's own address) instead of being refused. |
| `SUPPORT_EMAIL_REPLY_TO` | Optional mailbox that receives replies. Defaults to the sender address. |
| `SUPPORT_EMAIL_WORKSPACE_DOMAIN` | Optional. Gives each live workspace its own sending address on this domain, such as `acme@mail.example.com`, built from the workspace name. Renaming the workspace moves it to a new address, and earlier addresses keep receiving replies. Must be the domain of `SUPPORT_EMAIL_FORWARDING_ADDRESS`, so replies to it come back to the workspace. The provider must allow any sender on the domain. |
| `SUPPORT_EMAIL_FOOTER` | Optional plain-text sender details appended before the unsubscribe link. |

Campaigns can include an HTML version with images, a button, or email tracking alongside the plain-text copy. **Sent** means the SMTP server accepted the message. Replies go to the configured mailbox. The queue persists on disk and retries temporary SMTP rejections. If the app stops while a send is in progress, check the SMTP provider before sending again.

### Amazon SES SMTP

Verify the service's own sending domain in SES. Use the Region where that identity and the SMTP credentials are set up. Set `SUPPORT_SES_REGION` for the standard regional endpoint, or set `SUPPORT_SMTP_HOST` to the endpoint from the SES console. Use port 587 with STARTTLS, your SES-specific username and password, and the service sender in `SUPPORT_EMAIL_FROM`. A connected workspace mailbox supplies that workspace's Reply-To address. Check the Region's SES sandbox status before using customer addresses. [SES SMTP setup](https://docs.aws.amazon.com/ses/latest/dg/send-email-smtp.html) · [SES endpoints](https://docs.aws.amazon.com/general/latest/gr/ses.html)

Keep credentials in your deployment secret store or a private, git-ignored `.env.email` file. Run `node --env-file=.env.email smtp-check.mjs` to check the SMTP connection and authentication without sending mail, then start the server with `node --env-file=.env.email server.mjs`. The same settings cover one-off emails, sequence emails, and Inbox replies.

## Inbound email

In local demo mode, open **Inbox → Email setup → Receive sample email**. Select the **Email** queue to see email conversations. **Send email** sends to the address on the thread, and **Note** stays visible only to teammates. Inbound attachments can be downloaded in the thread. The demo records replies locally.

On a hosted installation with forwarding enabled, a workspace owner opens **Email setup**, enters the support address, and copies the PlentyChat forwarding address to their mail provider. Use automatic forwarding that preserves the original sender and recipient, such as an Outlook redirect rule. Send a message with the test subject to the support address to verify the forwarding rule. Replies use the workspace’s own address when `SUPPORT_EMAIL_WORKSPACE_DOMAIN` is set, otherwise the installation’s configured sending address, with the support address as Reply-To. Without a connected support address, Reply-To is the workspace’s own address.

Email Routing rejects mail that fails the original sender’s SPF or DMARC policy. Forwarding from Microsoft 365 and many other providers fails those checks, so those senders get a bounce. To accept forwarded mail, receive the domain with Amazon SES instead:

1. Verify the domain in SES in a Region that supports email receiving.
2. Add a receipt rule for the domain with an S3 action. It stores each message in a private bucket and publishes to an SNS topic.
3. Subscribe an SQS queue to the topic, and give the queue a dead-letter queue.
4. Create an IAM user that can only call `sqs:ReceiveMessage` and `sqs:DeleteMessage` on the queue, and `s3:GetObject`, `s3:DeleteObject` and `s3:ListBucket` on the bucket. Without `s3:ListBucket`, S3 reports an email that was already filed as access denied instead of missing, so it is retried.
5. Set `SUPPORT_SES_INBOUND_QUEUE_URL`, `SUPPORT_SES_INBOUND_ACCESS_KEY_ID` and `SUPPORT_SES_INBOUND_SECRET_ACCESS_KEY`.
6. Point the domain’s MX record at the Region’s inbound endpoint. Keep the Worker route until the change has propagated.

The server reads the queue, files each email once for each recipient as the Worker would, and then deletes the stored copy. SES reports the sender’s checks instead of rejecting mail, so PlentyChat applies them:

- Mail to a forwarding address is kept.
- Mail to a workspace’s own address is dropped when it fails a DMARC policy of reject or quarantine.
- Mail SES finds a virus in is dropped.

SES stores emails of up to 40 MB and bounces larger ones, so PlentyChat reads every email SES accepts. It keeps up to 25 MiB of each email's files, smallest first, and names every file it leaves out, with its size, at the end of the message. Files of types the workspace's attachment policy can't permit keep only their name and size, so they don't count. An email larger than 40 MiB, which only another setup could deliver, is filed with its sender and subject and a note saying its content wasn't kept; its stored copy stays in the bucket.

To file again emails SES stored whose queue message is gone, set `SUPPORT_SES_INBOUND_REFILE` to their locations as `<bucket>/<key>`, separated by spaces. The background process files each one when it starts, with the recipient and checks SES wrote into the stored copy, and deletes the copy once filed, so a location that stays in the setting finds nothing the next time. An email over 40 MiB keeps its copy, so it is filed again (and ignored as a duplicate) at each start. Remove the setting afterwards.

[SES email receiving](https://docs.aws.amazon.com/ses/latest/dg/receiving-email.html)

On a self-hosted installation, you can connect a mailbox directly by setting `SUPPORT_IMAP_ACCOUNTS` on the live server. It is a JSON array with one entry per workspace. Credentials stay on the server.

```json
[
  {
    "workspace": "support-workspace",
    "address": "support@example.com",
    "host": "imap.example.com",
    "username": "support@example.com",
    "password": "replace-with-your-mailbox-credential",
    "port": 993,
    "folder": "INBOX"
  }
]
```

Use your provider's TLS IMAP hostname and a credential allowed to access the mailbox. Send mail directly to the mailbox or forward it in a way that preserves the original sender and mail headers. The app reads the folder every 15 seconds, leaves mail and read flags in place, and imports emails received after its first sync. It imports messages up to 12 MiB and names any file it leaves out at the end of the message. **Email setup** shows when the mailbox last synced. The configured mailbox address is used as Reply-To for that workspace's emails.

New emails open separate Inbox conversations. The app uses Message-ID, In-Reply-To, References, and the sender address to connect replies. Outbound emails appear in Inbox when the recipient replies, with the original message in the same thread. This applies to emails sent after the upgrade. If a reply arrives without matching headers, it starts a new conversation. Inbox email replies go to the thread's sender.

In **Email setup**, configure approved sending addresses, trusted forwarders, and the email signature. In a web chat, **Email participants** lets a teammate select who receives a copy of an individual public reply. In Messenger settings, the unread reply fallback can send an email after the configured wait and thread the recipient's reply back into the original chat.

### Sending from a workspace's own domain

A workspace with a connected support address can send from it, such as support@acme.com, instead of from its address on PlentyChat's domain. The owner opens **Email setup → Send from your own address** and adds the three DKIM CNAME records Amazon SES gives for the domain. PlentyChat checks pending domains every few minutes and verified ones a few times a day. While a domain is verified and the support address is on it, email whose replies go to the support address comes from it: replies in conversations that customers started there, one-off and sequence emails, Messenger reminders and email copies. Conversations customers started on the workspace's PlentyChat address keep replying from that address. SES replaces each Message-ID, so PlentyChat keeps the one SES returns and customer replies still thread. If SES refuses a message for good, it goes out from the workspace's PlentyChat address instead and the server logs a warning.

It is off until all three settings are set, and needs forwarding and an HTTPS `SUPPORT_ORIGIN`:

- `SUPPORT_SES_SENDING_REGION`: the SES Region for the identities and the sending, such as `us-east-1`. The AWS account needs SES production access there; in the SES sandbox, mail to customers is refused and goes out from the PlentyChat address.
- `SUPPORT_SES_SENDING_ACCESS_KEY_ID` and `SUPPORT_SES_SENDING_SECRET_ACCESS_KEY`: an IAM user that can only call `ses:CreateEmailIdentity`, `ses:GetEmailIdentity`, `ses:DeleteEmailIdentity`, `ses:TagResource`, `ses:SendEmail` and `ses:SendRawEmail`.

Each identity PlentyChat creates is tagged with the installation's hostname and the workspace. One domain belongs to one workspace. A domain that SES already has is replaced only when this installation created it and no workspace still uses it, which gives it new records, so nobody inherits a verification they didn't make. PlentyChat's own domains and public mailbox domains such as gmail.com can't be added.

## Calls (off by default)

Calls are hidden and their APIs answer 404 unless the server sets `SUPPORT_CALLS=1`. They connect browsers directly, with no relay server, so a call between two networks rarely connects. With the setting on:

In an open Messenger conversation, a teammate can use **Call** to invite the customer to a voice or video call. The customer chooses **Join call** and can share a browser tab using **Share screen**. The browsers must be able to establish a direct peer connection. Closing Messenger ends the call.

**Reports → Calls** shows waiting Messenger callers and call outcomes. An owner can pin a waiting caller to an eligible teammate. Browser-call recording and supervision require separate approval from both participants. Authorized teammates can review saved audio and add a manual transcript.

Owners can configure a numbered **Browser support line** menu from the Calls report. The published link opens an intake page where customers can choose a staffed team, request a browser callback, or continue in Messenger. When an eligible teammate declines an offer, the queue moves to the next eligible teammate.

## Sequences

Open **Sequences → New sequence**. Choose a custom event or saved segment for entry, then add message and wait steps in order. **Delay** waits for a duration. **Wait until a date** releases all participants at the chosen time, which the editor displays in your browser’s time zone. **Go live** starts enrollment. Each contact enters once. For event-based entry, use **Entry audience** to require membership in a saved segment when a new event arrives. To test an event-based sequence, start with a tester segment, inspect the tester runs in **Activity**, then pause and broaden the audience before resuming.

**Pause** stops new entries and freezes relative delays. Calendar waits keep their original date. Resume to continue. Edits while paused apply to future entries. Contacts already enrolled retain their original steps. Enable **Stop follow-ups when the customer replies** to end their run after a Messenger reply or a reply to that sequence's email. The activity panel shows entries, waiting contacts, completed runs, and delivery results across both channels. Open **Change history** to see who changed the sequence, when, and which steps were added.

Use **Audience branch** to direct a contact to one of two later steps based on a saved segment. Add **End path** where a path should finish. Before launching, connect both destinations and ensure every step is reachable. **Contact tag** adds or removes a managed tag. **Require completion of** can gate entry on another sequence finishing, and **Exit audience** blocks or stops matching contacts. In a live sequence, **Edit wait** changes a relative delay while preserving elapsed time for contacts already waiting on that version of the step.

**View performance** lists contacts waiting at a message, those who completed it, and the sequence’s finished and exited contacts. Set a **Conversion goal event** and its time window to count contacts who trigger the event after entry. Goal reporting leaves delivery running unless an exit rule also applies.

Add a **Three-way experiment**, set three allocations adding up to 100%, and connect each arm to a different step. Sequence performance shows assigned contacts and conversions for each arm.

Add named entry paths to start contacts at different steps. A recurring schedule can admit a contact again on a later occurrence. In the canvas, select multiple blocks to copy them with their links. Use an online wait, company priority, or a tracked email open to choose a later step. For **Branch by email open**, enable tracking on an earlier email, choose the fallback deadline, and connect both destinations. A sequence can also send mapped fields to an approved webhook.

Messages appear in the chat widget and are visible to teammates in Inbox. Returning chat visitors use their existing sessions. An anonymous visitor who tracked an event can open the widget to see messages for that browser. For signed-in customers before their first chat, use **Messenger setup** to generate a separate identity key. From your backend, call `POST /messenger/identity` with that key as a bearer token and JSON containing the same `user_id` you use for events. Pass the returned `messenger_token` to `SupportDesk('boot', { messenger_token: token, event_token: eventToken })`. Refresh the widget identity after its one-hour expiry and call `shutdown` on sign-out. Event keys and event identity tokens keep their existing event permissions.

## Workspace appearance

The support desk opens in a light theme. You can switch themes from **Your account**. In **Contacts**, select **Add filter**, choose a field, and apply its condition from the inline editor. Click an existing filter chip to edit it, or choose **Columns** to display standard and custom data in the table. Column choices are kept in this browser for each account and workspace.

## Install the widget

The embedded widget remembers the five standard `utm_*` values from a tagged visit on that storefront. PlentyChat adds them to the contact's acquisition fields when the visitor starts a chat or boots with a verified identity. Untagged visits leave attribution in place. A subsequent tagged visit replaces it.

After a client-side route change, call `SupportDesk('update')` once the new URL is active. The widget reevaluates website workflows for that path. If the route change also updates the signed identity, pass the fresh `messenger_token` or `event_token` as the second argument.

Visitors can open **Help** in the widget before signing in or starting a conversation. They can browse collections, search listed articles, and read them in the widget. To use a specific published Help Center for an installation, add `data-help-center="your-center-slug"` to its embed script.

In **Widget setup → Starting a chat**, a workspace owner can require visitors to search Help before opening a conversation. The search results provide a **Start a chat** button. Customers with a verified Messenger identity can start immediately.

Select the workspace that should receive the conversations, then open **Widget setup**. Paste its snippet before the closing `</body>` tag on your site. Use the support server’s HTTPS origin in the snippet for a live storefront. If your storefront has a Content Security Policy, allow that origin in `script-src`, `frame-src`, and `connect-src` for browser events.

Your site can open or close Messenger with `SupportDesk('show')` and `SupportDesk('hide')`. To open a published article from a custom Help button, call `SupportDesk('showArticle', { id: 42, center: 'support', locale: 'en' })` with the article ID, center slug, and language from its Help Center URL. Closing the embedded chat returns focus to the button that opened it. In an open conversation, **Search conversation** finds repeated words or phrases. Use the arrow buttons or **Enter** and **Shift+Enter** to move between matches, and **Escape** to close search.

For a live deployment, run a single instance behind an HTTPS reverse proxy. Mount a persistent volume for the SQLite database and configure the proxy to stream `/api/workspaces/:id/inbox/stream` without buffering. Set these environment variables on the server.

| Variable | Purpose |
| --- | --- |
| `SUPPORT_ORIGIN` | Public HTTPS origin of the desk, for example `https://support.example.com`. |
| `SUPPORT_API_ORIGIN` | Optional public HTTPS origin for server-to-server APIs (events, Messenger identity, Articles API, SCIM, workflow callbacks), for example `https://api.example.com`. Defaults to `SUPPORT_ORIGIN` when unset. |
| `SUPPORT_ORIGIN_ALIASES` | Optional earlier HTTPS origins of this installation, separated by commas, for example `https://support-old.example.com` after a move to a new domain. Messenger snippets installed with them keep working and a Desk tab still open there can save; links, emails and new snippets use `SUPPORT_ORIGIN`. Point the old domain at the same server. |
| `SUPPORT_PASSWORD` | Long, unique password for the initial owner account. Once the owner chooses their own password (in **Account settings** or with **Forgot password?**), this one stops working. Scripts can also use HTTP Basic authentication with the owner’s email address (or `SUPPORT_USER`) and current password, until the owner turns on two-factor sign-in. |
| `SUPPORT_USER` | Initial owner's @mention handle. Defaults to `admin`. Use 2–32 letters, digits, hyphens, or underscores. Until the owner has an email address, they sign in with this instead. |
| `SUPPORT_USER_EMAIL` | Email address the initial owner signs in with. Optional. It's applied once, when the owner has no address yet; after that the owner changes it in **Account settings**. |
| `SUPPORT_WORKSPACE_OWNER_EMAILS` | Comma-separated email addresses of existing accounts to make owners (Full seat) of the first workspace when the server starts. Optional; lets you run that workspace from your own account instead of the built-in owner. An account is added once: if it has ever been a member, it's left as **Team** has it, so removing or demoting it there sticks. An address with no account yet is added at the first start after that account exists. |
| `SUPPORT_AGENT_NAME` | Display name for the initial owner. New installs default to `Support Admin`. |
| `SUPPORT_SERVICE_NAME` | Name displayed in the support desk. Defaults to `Support Desk`. |
| `SUPPORT_WORKSPACE_NAME` | Initial workspace name for a new database. Defaults to `Support Workspace`. |
| `WIDGET_ALLOWED_ORIGINS` | Space-separated storefront origins allowed to embed the widget and send browser events. Include each storefront origin that uses the widget. |
| `SUPPORT_DB` | SQLite database path on the persistent volume. |
| `SUPPORT_CLOUDFLARE_WEB_ANALYTICS` | Set to `1` if Cloudflare Web Analytics is turned on for your domain. It lets Cloudflare's analytics script load and send visit counts. Leave it unset otherwise. |
| `SUPPORT_LOG_DRAIN_URL` | Optional `https://` URL that receives the server's log lines as NDJSON, such as a LogScout app's ingest URL (`https://logscout.co/ingest/<token>`). It gets everything the server prints, unhandled errors with their stack, crashes, 5xx responses, requests that take 2 seconds or more to start answering, and times the event loop was blocked for 2 seconds or more. Logged paths leave out query strings and long tokens. On Cloudflare the Worker also sends container starts, stops and proxy failures, so an outage is recorded while the container is down, and the container's supervisor sends server restarts and release swaps. Treat it as a secret: anyone with it can write to your logs. |
| `SUPPORT_READ_PROCESSES` | How many read processes run slow read-only queries (contact searches, the Intercom import page) so they don't hold up other requests. Defaults to `1`. `0` runs them on the server's own thread, as before. |
| `SUPPORT_READ_TIME_LIMIT_MS` | How long one of those queries may take, from when it's asked for, before it's stopped and that request gets a 503 asking to narrow it down. Defaults to `30000` (30 seconds). Other requests aren't affected either way. |
| `SUPPORT_FILE_STORE` | Where chat images, email attachments, recovered Intercom files, Help Center images and logos, profile pictures, Messenger logos, outbound email images, the signature logo on each sent reply and Messenger call recordings are kept: an absolute directory (or `file:` URL) on a persistent volume, or the address of a file bridge. Unset keeps them in SQLite. When set, files are still saved in SQLite first and moved there in the background, including files saved before it was set; the server logs its progress. The Cloudflare container sets it to the Worker's R2 bridge. Keep it set once files have moved: without it they can't be read. |
| `SUPPORT_DURABLE_COMMITS` | Cloudflare only. `sync` (the default) makes every commit wait, with the whole server, until Cloudflare's durable copy has it. `async` lets the server keep working while commits travel, several at a time; each response and outgoing request then waits until the commits made before it are durable, so nothing is acknowledged or shown before it is. `async-relaxed` holds a response only for the request's own commits, so another request may show a commit that is still travelling. Either way a failed transfer stops the server before anything waiting on it is answered. |
| `HOST` / `PORT` | Bind address and port. Default to `127.0.0.1` and `3000`. |
| `NODE_ENV` | Set to `production` to send the desk's JavaScript as one bundled file, which loads much faster than its separate module files. The Docker image and the Cloudflare container set it. Leave it unset while you edit files in `public/`, so a reload shows your change without restarting the server. |
| `SUPPORT_BUNDLES` | In production, the directory of ready-made browser bundles (`desk.js`, `embed.js`, `article-editor.js`), which `node scripts/build-bundles.mjs <directory>` writes. Defaults to `public/.bundles`, where the Dockerfile puts them. A bundle that isn't there is built when it is first asked for. |

Each install snippet names its workspace. Existing snippets without a workspace continue to use the initial workspace, and calls to the original widget API name remain supported. The widget keeps chat history in the visitor’s browser through a session token. A different browser, storefront origin, or workspace starts a separate chat.
