// Generates workspace-specific installation code and cutover playbooks for websites,
// ecommerce stores, iOS apps, and Intercom migrations.

function embedSnippet({ origin, slug, helpCenterSlug }) {
  const centerAttr = helpCenterSlug && helpCenterSlug !== 'support'
    ? ` data-help-center="${helpCenterSlug}"`
    : '';
  return `<script async src="${origin}/embed.js" data-workspace="${slug}"${centerAttr}></script>`;
}

function preloadQueueSnippet() {
  return `window.SupportDesk ||= function (...args) {
  (window.SupportDesk.q ||= []).push(args);
};`;
}

function signedInIdentitySnippets(origin, apiOrigin = origin, serviceName = 'PlentyChat') {
  return {
    backendNode: `// Run on YOUR authenticated backend (keep keys in server secrets, never in browser JS)
async function issueSupportTokens(user) {
  const headers = key => ({
    Authorization: \`Bearer \${key}\`,
    'Content-Type': 'application/json',
  });
  const payload = JSON.stringify({
    user_id: String(user.id),
    name: user.name,
    email: user.email,
  });
  const [msgRes, evtRes] = await Promise.all([
    fetch('${apiOrigin}/messenger/identity', { method: 'POST', headers: headers(process.env.PLENTYCHAT_MESSENGER_KEY), body: payload }),
    fetch('${apiOrigin}/events/identity', { method: 'POST', headers: headers(process.env.PLENTYCHAT_EVENT_KEY), body: payload }),
  ]);
  if (!msgRes.ok || !evtRes.ok) throw new Error('Could not issue ${serviceName} identity tokens');
  const { messenger_token, expires_at } = await msgRes.json();
  const { token: event_token } = await evtRes.json();
  return { messenger_token, event_token, expires_at };
}`,
    browserBoot: `// Call after your customer signs in (refresh before the 1-hour expiry)
window.SupportDesk('boot', {
  messenger_token: tokens.messenger_token,
  event_token: tokens.event_token,
});

// Call on sign-out or when switching accounts
window.SupportDesk('shutdown');`,
  };
}

function cspDirectives(origin) {
  return {
    'script-src': origin,
    'frame-src': origin,
    'connect-src': origin,
    headerExample: `Content-Security-Policy: script-src 'self' ${origin}; frame-src 'self' ${origin}; connect-src 'self' ${origin};`,
  };
}

export function buildWebsiteGuide({
  origin,
  apiOrigin = origin,
  serviceName = 'PlentyChat',
  workspace,
  helpCenterSlug = 'support',
  platform = 'html',
  signedInIdentity = false,
  widgetAllowedOrigins = [],
}) {
  const normalized = String(platform || 'html').toLowerCase();
  const snippet = embedSnippet({ origin, slug: workspace.slug, helpCenterSlug });
  const isLocal = !origin.startsWith('https://');
  const previewUrl = `${origin}/chat?workspace=${encodeURIComponent(workspace.slug)}`;
  const helpCenterUrl = `${origin}/help/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(helpCenterSlug)}`;

  const platformSnippets = {
    html: {
      label: 'HTML / Static Site',
      placement: 'Paste directly above the closing </body> tag on every page.',
      code: `${snippet}`,
    },
    nextjs: {
      label: 'Next.js (App Router)',
      placement: 'Add <Script> in app/layout.tsx and call SupportDesk("update") on client route changes.',
      code: `// app/layout.tsx
import Script from 'next/script';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script
          src="${origin}/embed.js"
          data-workspace="${workspace.slug}"${helpCenterSlug !== 'support' ? `\n          data-help-center="${helpCenterSlug}"` : ''}
          strategy="afterInteractive"
        />
      </body>
    </html>
  );
}

// components/SupportRouteSync.tsx ('use client')
'use client';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

export function SupportRouteSync() {
  const pathname = usePathname();
  useEffect(() => {
    window.SupportDesk?.('update');
  }, [pathname]);
  return null;
}`,
    },
    react: {
      label: 'React SPA (Vite / CRA)',
      placement: 'Add the <script> tag to index.html before </body> and sync SPA route changes.',
      code: `<!-- index.html (before </body>) -->
${snippet}

// Inside your router wrapper
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

export function SupportRouteSync() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.SupportDesk?.('update');
  }, [pathname]);
  return null;
}`,
    },
    vue: {
      label: 'Vue / Nuxt',
      placement: 'Load the script in index.html or nuxt.config.ts and call SupportDesk("update") on route changes.',
      code: `// nuxt.config.ts
export default defineNuxtConfig({
  app: {
    head: {
      script: [{ src: '${origin}/embed.js', async: true, 'data-workspace': '${workspace.slug}'${helpCenterSlug !== 'support' ? `, 'data-help-center': '${helpCenterSlug}'` : ''} }],
    },
  },
});

// plugins/support.client.ts
export default defineNuxtPlugin(() => {
  const router = useRouter();
  router.afterEach(() => {
    (window as any).SupportDesk?.('update');
  });
});`,
    },
    wordpress: {
      label: 'WordPress',
      placement: 'Install WPCode (or another header/footer plugin), open Code Snippets → Header & Footer, paste into Footer, and Save.',
      code: snippet,
    },
    webflow: {
      label: 'Webflow',
      placement: 'Open Site settings → Custom code → Footer code, paste the snippet, Save changes, and click Publish.',
      code: snippet,
    },
    squarespace: {
      label: 'Squarespace',
      placement: 'Open Website → Pages → Website Tools → Code Injection → Footer, paste the snippet, and Save (requires Core plan or higher).',
      code: snippet,
    },
    framer: {
      label: 'Framer',
      placement: 'Open Site Settings → General → Custom Code → End of <body> tag, paste the snippet, Save, and Publish.',
      code: snippet,
    },
  };

  const chosen = platformSnippets[normalized] || platformSnippets.html;
  const warnings = [];
  if (workspace.environment === 'developer') {
    warnings.push('This is a Developer workspace and cannot be embedded on a live website. Create or switch to a live workspace for production.');
  }
  if (isLocal) {
    warnings.push(`This server is running at a local origin (${origin}). Before going live on a public site, deploy ${serviceName} behind HTTPS with SUPPORT_ORIGIN set.`);
  }
  if (widgetAllowedOrigins.length) {
    warnings.push(`WIDGET_ALLOWED_ORIGINS is active (${widgetAllowedOrigins.join(', ')}). Ensure your website origin is included.`);
  }

  return {
    channel: 'website',
    platform: normalized,
    platformLabel: chosen.label,
    workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug, environment: workspace.environment },
    embedSnippet: snippet,
    placement: chosen.placement,
    code: chosen.code,
    preloadQueueSnippet: preloadQueueSnippet(),
    signedInIdentity: signedInIdentity ? signedInIdentitySnippets(origin, apiOrigin, serviceName) : null,
    widgetApiMethods: {
      open: "SupportDesk('show')",
      close: "SupportDesk('hide')",
      routeChanged: "SupportDesk('update')",
      openArticle: `SupportDesk('showArticle', { id: 1, center: '${helpCenterSlug}', locale: 'en' })`,
      trackEvent: "SupportDesk('trackEvent', 'pricing-viewed', { plan: 'pro' })",
      logout: "SupportDesk('shutdown')",
    },
    csp: cspDirectives(origin),
    previewUrl,
    helpCenterUrl,
    warnings,
    verificationSteps: [
      'Publish the snippet onto your website.',
      'Open any public page of your website and confirm the chat launcher appears in the corner.',
      'Click the launcher to confirm Messenger opens with your welcome screen and Help articles.',
      `Run verify_channel_installation to confirm ${serviceName} detected live traffic from your domain.`,
    ],
  };
}

export function buildEcommerceGuide({
  origin,
  apiOrigin = origin,
  serviceName = 'PlentyChat',
  workspace,
  helpCenterSlug = 'support',
  platform = 'shopify',
  storefrontOrigin = '',
  signedInIdentity = true,
  widgetAllowedOrigins = [],
}) {
  const normalized = String(platform || 'shopify').toLowerCase();
  const base = buildWebsiteGuide({
    origin,
    apiOrigin,
    serviceName,
    workspace,
    helpCenterSlug,
    platform: 'html',
    signedInIdentity,
    widgetAllowedOrigins,
  });
  const snippet = base.embedSnippet;

  const platformGuides = {
    shopify: {
      label: 'Shopify',
      placement: 'In Shopify Admin, open Online Store → Themes → … → Edit code → layout/theme.liquid. Paste directly above </body> and click Save.',
      code: `{%- comment -%} Paste directly above </body> in layout/theme.liquid {%- endcomment -%}
<script>
window.SupportDesk ||= function (...args) {
  (window.SupportDesk.q ||= []).push(args);
};
</script>
${snippet}
{% if customer %}
<script>
// Exchange your Shopify customer session for ${serviceName} identity tokens via your App Proxy or backend
fetch('/apps/plentychat/identity', { credentials: 'same-origin' })
  .then(r => r.ok ? r.json() : null)
  .then(tokens => {
    if (tokens?.messenger_token) {
      window.SupportDesk('boot', {
        messenger_token: tokens.messenger_token,
        event_token: tokens.event_token,
      });
    }
  })
  .catch(() => {});
</script>
{% endif %}`,
      storefrontEvents: `// Track key ecommerce funnel events in the browser (e.g., product & cart templates)
window.SupportDesk('trackEvent', 'product-viewed', {
  product_id: String(product.id),
  title: product.title,
  price: { amount: product.price, currency: Shopify.currency.active },
});

window.SupportDesk('trackEvent', 'added-to-cart', {
  sku: item.sku,
  quantity: item.quantity,
});`,
    },
    woocommerce: {
      label: 'WooCommerce (WordPress)',
      placement: 'Add via WPCode (Code Snippets → Header & Footer → Footer) or enqueue in your child theme functions.php.',
      code: `// functions.php (or WPCode PHP snippet)
add_action('wp_footer', function () {
  ?>
  <script>
  window.SupportDesk ||= function (...args) { (window.SupportDesk.q ||= []).push(args); };
  </script>
  ${snippet}
  <?php
});

// Send order-placed events from your server when checkout completes
add_action('woocommerce_thankyou', function ($order_id) {
  $order = wc_get_order($order_id);
  if (!$order) return;
  wp_remote_post('${apiOrigin}/events', [
    'headers' => [
      'Authorization' => 'Bearer ' . PLENTYCHAT_EVENT_KEY,
      'Content-Type'  => 'application/json',
    ],
    'body' => wp_json_encode([
      'event_name' => 'order-placed',
      'created_at' => $order->get_date_created()->getTimestamp(),
      'email'      => $order->get_billing_email(),
      'metadata'   => [
        'order_id' => (string) $order->get_order_number(),
        'total'    => [
          'amount'   => (int) round($order->get_total() * 100),
          'currency' => $order->get_currency(),
        ],
      ],
    ]),
  ]);
});`,
      storefrontEvents: `window.SupportDesk('trackEvent', 'added-to-cart', { product_id: '123', quantity: 1 });`,
    },
    bigcommerce: {
      label: 'BigCommerce',
      placement: 'Open Storefront → Script Manager → Create a Script → Location: Footer, Pages: All pages, Category: Essential.',
      code: `<script>
window.SupportDesk ||= function (...args) { (window.SupportDesk.q ||= []).push(args); };
</script>
${snippet}`,
      storefrontEvents: `window.SupportDesk('trackEvent', 'checkout-started', { cart_value: { amount: 4900, currency: 'USD' } });`,
    },
    'custom-store': {
      label: 'Custom Ecommerce Storefront',
      placement: 'Insert the embed snippet before </body> on all storefront templates, boot signed-in customers from your backend, and post order webhooks to /events.',
      code: `<script>
window.SupportDesk ||= function (...args) { (window.SupportDesk.q ||= []).push(args); };
</script>
${snippet}`,
      storefrontEvents: `window.SupportDesk('trackEvent', 'added-to-cart', { sku: 'SKU-100', quantity: 1 });`,
    },
  };

  const chosen = platformGuides[normalized] || platformGuides['custom-store'];
  const serverOrderWebhook = `// Server-side webhook handler (Shopify orders/create, Stripe checkout.session.completed, etc.)
await fetch('${apiOrigin}/events', {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.PLENTYCHAT_EVENT_KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    event_name: 'order-placed',
    created_at: Math.floor(new Date(order.createdAt).getTime() / 1000),
    user_id: String(order.customerId), // or email if unique in workspace
    metadata: {
      order_number: order.number,
      order_url: { url: order.adminUrl, value: \`Order #\${order.number}\` },
      total: { amount: order.totalCents, currency: order.currency || 'USD' },
    },
  }),
});`;

  return {
    ...base,
    channel: 'ecommerce',
    platform: normalized,
    platformLabel: chosen.label,
    storefrontOrigin: storefrontOrigin || null,
    placement: chosen.placement,
    code: chosen.code,
    storefrontEvents: chosen.storefrontEvents,
    serverOrderWebhook,
    liveOrderLookupNote: 'To display live order status from your store API inside Inbox Details, configure SUPPORT_DATA_CONNECTOR_HOSTS and SUPPORT_DATA_CONNECTOR_CREDENTIALS and create a Data Connector in Settings → Integrations → Data connectors.',
    verificationSteps: [
      `Paste the snippet into your ${chosen.label} theme/footer and save/publish.`,
      'Open your storefront in a private window and verify the Messenger launcher matches your store branding.',
      'Sign in as a test shopper (if signed-in identity is enabled) and verify SupportDesk("boot", ...) links to their contact profile.',
      'Send a test order inquiry and verify your team sees it in Inbox with Local Orders & saved replies ready.',
      `Run verify_channel_installation to confirm ${serviceName} detected live traffic from your storefront domain.`,
    ],
  };
}

export function buildIosGuide({
  origin,
  apiOrigin = origin,
  serviceName = 'PlentyChat',
  workspace,
  helpCenterSlug = 'support',
  framework = 'swiftui',
  bundleId = 'com.example.YourApp',
  signedInIdentity = false,
  hasOnboarding = false,
  hasPushTest = false,
}) {
  const normalized = String(framework || 'swiftui').toLowerCase();
  const isLocal = !origin.startsWith('https://');
  const slug = workspace.slug;

  const swiftClient = `import Foundation
import Security

/// Native ${serviceName} client matching the mobile API endpoints.
final class PlentyChatClient: @unchecked Sendable {
    let origin: URL
    let workspace: String
    private let session: URLSession

    init(origin: String = "${origin}", workspace: String = "${slug}") {
        self.origin = URL(string: origin)!
        self.workspace = workspace
        self.session = URLSession(configuration: .ephemeral)
    }

    struct HelpCollection: Codable, Identifiable { let id: Int; let name: String; let description: String? }
    struct HelpArticle: Codable, Identifiable { let id: Int; let title: String; let description: String?; let path: String }
    struct HelpPage: Decodable {
        struct Center: Decodable { let name: String; let slug: String; let locale: String }
        let center: Center?; let collections: [HelpCollection]; let articles: [HelpArticle]
    }
    struct MobileCarousel: Decodable {
        struct Page: Decodable { let title: String; let body: String }
        let pages: [Page]; let permission: String
    }
    struct ThreadMessage: Decodable, Identifiable {
        let id: Int; let sender: String; let body: String; let authorName: String?
    }
    struct MessengerThread: Decodable {
        let id: Int; let replyLocked: Bool?; let messages: [ThreadMessage]
    }
    struct StartedThread: Decodable { let token: String?; let thread: MessengerThread }

    private func endpoint(_ path: String, query: [URLQueryItem] = []) -> URL {
        var parts = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        parts.path = path
        let items = [URLQueryItem(name: "workspace", value: workspace)] + query
        parts.queryItems = items
        return parts.url!
    }

    func fetchHelp(collection: Int? = nil, query: String = "", center: String = "${helpCenterSlug}") async throws -> HelpPage {
        var q = [URLQueryItem(name: "center", value: center)]
        if let collection { q.append(URLQueryItem(name: "collection", value: String(collection))) }
        if !query.isEmpty { q.append(URLQueryItem(name: "q", value: String(query.prefix(150)))) }
        let (data, _) = try await session.data(from: endpoint("/api/widget/help", query: q))
        return try JSONDecoder().decode(HelpPage.self, from: data)
    }

    func fetchOnboarding() async throws -> MobileCarousel? {
        let (data, _) = try await session.data(from: endpoint("/api/widget/mobile-onboarding"))
        return try JSONDecoder().decode(MobileCarousel?.self, from: data)
    }

    func startChat(name: String, email: String, message: String, messengerToken: String? = nil) async throws -> StartedThread {
        var req = URLRequest(url: endpoint("/api/widget/start"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let messengerToken { req.setValue("Bearer \\(messengerToken)", forHTTPHeaderField: "Authorization") }
        req.httpBody = try JSONSerialization.data(withJSONObject: ["name": name, "email": email, "message": message])
        let (data, _) = try await session.data(for: req)
        return try JSONDecoder().decode(StartedThread.self, from: data)
    }

    func fetchThread(id: Int, token: String) async throws -> MessengerThread? {
        var req = URLRequest(url: endpoint("/api/widget/thread", query: [URLQueryItem(name: "id", value: String(id))]))
        req.setValue("Bearer \\(token)", forHTTPHeaderField: "Authorization")
        let (data, _) = try await session.data(for: req)
        return try JSONDecoder().decode(MessengerThread?.self, from: data)
    }

    func reply(threadId: Int, token: String, message: String, anchorMessageId: Int) async throws -> MessengerThread {
        var req = URLRequest(url: endpoint("/api/widget/thread", query: [URLQueryItem(name: "id", value: String(threadId))]))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \\(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["message": message, "anchor": anchorMessageId])
        let (data, _) = try await session.data(for: req)
        return try JSONDecoder().decode(MessengerThread.self, from: data)
    }
}`;

  const swiftUiUsage = `import SwiftUI
import UserNotifications

struct SupportSheet: View {
    let client = PlentyChatClient()
    @State private var thread: PlentyChatClient.MessengerThread?
    @State private var token: String?
    @State private var name = ""
    @State private var email = ""
    @State private var draft = ""

    var body: some View {
        NavigationStack {
            if let thread {
                List(thread.messages) { msg in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(msg.authorName ?? (msg.sender == "customer" ? "You" : "Support")).font(.caption.bold())
                        Text(msg.body)
                    }
                }
                .safeAreaInset(edge: .bottom) {
                    HStack {
                        TextField("Reply…", text: $draft).textFieldStyle(.roundedBorder)
                        Button("Send") {
                            Task {
                                guard let token, let anchor = thread.messages.first?.id else { return }
                                self.thread = try? await client.reply(threadId: thread.id, token: token, message: draft, anchorMessageId: anchor)
                                draft = ""
                            }
                        }
                    }.padding()
                }
                .navigationTitle("Support")
            } else {
                Form {
                    TextField("Name", text: $name)
                    TextField("Email", text: $email).keyboardType(.emailAddress).textInputAutocapitalization(.never)
                    TextField("How can we help?", text: $draft, axis: .vertical)
                    Button("Start chat") {
                        Task {
                            if let started = try? await client.startChat(name: name, email: email, message: draft) {
                                self.token = started.token
                                self.thread = started.thread
                                draft = ""
                            }
                        }
                    }
                }
                .navigationTitle("Contact Support")
            }
        }
    }
}`;

  const uikitWrapper = `import UIKit
import SwiftUI

// Present from any UIViewController in a UIKit app:
func presentSupportSheet(from controller: UIViewController) {
    let host = UIHostingController(rootView: SupportSheet())
    controller.present(host, animated: true)
}`;

  const pushHandling = `// Handle ${serviceName} push payloads in UNUserNotificationCenterDelegate:
// Reply notification userInfo: { "bettercom": { "workspace": "${slug}", "thread": 123, "kind": "messenger" } }
// Campaign notification userInfo: { "bettercomCampaign": { "workspace": "${slug}", "destination": "help" | "onboarding" } }
func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let info = response.notification.request.content.userInfo
    if let route = info["bettercom"] as? [String: Any], route["workspace"] as? String == "${slug}",
       let threadId = route["thread"] as? Int {
        // Open SupportSheet directly to threadId
    }
    if let campaign = info["bettercomCampaign"] as? [String: String], campaign["workspace"] == "${slug}" {
        let destination = campaign["destination"] // "help" or "onboarding"
        // Present Help or Mobile Onboarding sheet
    }
    done()
}`;

  const warnings = [];
  if (isLocal) {
    warnings.push(`Server origin is local (${origin}). iOS App Transport Security requires HTTPS in production; localhost/127.0.0.1 works in the iOS Simulator for local testing.`);
  }
  if (!hasOnboarding) {
    warnings.push('Mobile onboarding carousel is not published yet. Use configure_mobile_ios to publish 2–6 welcome screens and optional notification prompt.');
  }

  return {
    channel: 'ios',
    framework: normalized,
    workspace: { id: workspace.id, name: workspace.name, slug },
    serverOrigin: origin,
    endpoints: {
      help: `${origin}/api/widget/help?workspace=${encodeURIComponent(slug)}`,
      mobileOnboarding: `${origin}/api/widget/mobile-onboarding?workspace=${encodeURIComponent(slug)}`,
      startChat: `${origin}/api/widget/start?workspace=${encodeURIComponent(slug)}`,
      thread: `${origin}/api/widget/thread?workspace=${encodeURIComponent(slug)}`,
      signedInIdentity: `${apiOrigin}/messenger/identity`,
    },
    swiftClient,
    viewCode: normalized === 'uikit' ? `${swiftUiUsage}\n\n${uikitWrapper}` : swiftUiUsage,
    pushHandling,
    signedInIdentity: signedInIdentity ? signedInIdentitySnippets(origin, apiOrigin, serviceName).backendNode : null,
    companionAppInstructions: {
      directory: 'mobile/',
      generateProject: 'cd mobile && xcodegen generate',
      runScheme: 'Open BettercomMobile.xcodeproj, run the BettercomMobile scheme, and enter your server origin and workspace slug.',
      simulatorPushCommand: `xcrun simctl push booted ${bundleId} support-test.apns`,
      hasPushTestPayload: hasPushTest,
    },
    warnings,
    verificationSteps: [
      'Add PlentyChatClient.swift and SupportSheet.swift to your Xcode target (or run the reference app in mobile/).',
      `Ensure your ${serviceName} origin uses HTTPS (or localhost in Simulator).`,
      'Open Help to confirm published Help Center collections and articles render natively.',
      'Open Onboarding to verify the published mobile carousel and notification permission prompt.',
      `Send a test chat from the iOS app and confirm it appears in ${serviceName} Inbox and replies sync back.`,
    ],
  };
}

export function buildIntercomCutoverGuide({
  origin,
  apiOrigin = origin,
  serviceName = 'PlentyChat',
  workspace,
  helpCenterSlug = 'support',
  channels = ['website'],
  customHelpDomain = '',
}) {
  const slug = workspace.slug;
  const snippet = embedSnippet({ origin, slug, helpCenterSlug });
  const channelSet = new Set(Array.isArray(channels) ? channels.map(c => String(c).toLowerCase()) : ['website']);

  const webSdkMigration = [
    {
      intercom: 'Intercom widget script (<script src="https://widget.intercom.io/widget/APP_ID">)',
      replacement: snippet,
    },
    {
      intercom: "Intercom('boot', { app_id, user_id, email, name, user_hash })",
      replacement: `1) Server calls POST ${apiOrigin}/messenger/identity (Bearer PLENTYCHAT_MESSENGER_KEY) and POST ${apiOrigin}/events/identity (Bearer PLENTYCHAT_EVENT_KEY)\n2) Browser calls SupportDesk('boot', { messenger_token, event_token })`,
    },
    {
      intercom: "Intercom('update')",
      replacement: "SupportDesk('update')",
    },
    {
      intercom: "Intercom('shutdown')",
      replacement: "SupportDesk('shutdown')",
    },
    {
      intercom: "Intercom('show') / Intercom('hide')",
      replacement: "SupportDesk('show') / SupportDesk('hide')",
    },
    {
      intercom: "Intercom('showArticle', 12345)",
      replacement: `SupportDesk('showArticle', { id: <articleId>, center: '${helpCenterSlug}', locale: 'en' })`,
    },
    {
      intercom: "Intercom('trackEvent', 'ordered', { order_id: '123' })",
      replacement: "SupportDesk('trackEvent', 'ordered', { order_id: '123' })",
    },
    {
      intercom: 'POST https://api.intercom.io/events',
      replacement: `POST ${apiOrigin}/events (Authorization: Bearer PLENTYCHAT_EVENT_KEY — same Intercom Data Events JSON body format!)`,
    },
  ];

  const iosSdkMigration = channelSet.has('ios') ? [
    { intercom: 'Intercom.setApiKey(_:forAppId:)', replacement: `PlentyChatClient(origin: "${origin}", workspace: "${slug}")` },
    { intercom: 'Intercom.loginUser(with:)', replacement: `Fetch messenger_token from your backend (POST ${apiOrigin}/messenger/identity) and pass to PlentyChatClient.startChat/fetchThread` },
    { intercom: 'Intercom.present(.messages)', replacement: 'Present NativeMessenger / SupportSheet' },
    { intercom: 'Intercom.present(.helpCenter)', replacement: 'Present HelpDirectory (backed by /api/widget/help)' },
    { intercom: 'Intercom.presentCarousel(...)', replacement: 'Present MobileOnboarding (backed by /api/widget/mobile-onboarding)' },
    { intercom: 'Intercom.logout()', replacement: 'Call clearMessengerResume() to wipe Keychain resume token' },
  ] : null;

  return {
    workspace: { id: workspace.id, name: workspace.name, slug },
    embedSnippet: snippet,
    helpCenterUrl: `${origin}/help/${encodeURIComponent(slug)}/${encodeURIComponent(helpCenterSlug)}`,
    webSdkMigration,
    ...(iosSdkMigration && { iosSdkMigration }),
    ...(channelSet.has('ecommerce') && {
      ecommerceCutover: {
        shopify: `In Online Store → Themes → theme.liquid, remove the Intercom widget script and window.intercomSettings block, and paste the ${serviceName} embed snippet above </body>.`,
        woocommerce: `Deactivate the Intercom WordPress plugin and install the ${serviceName} footer snippet + server order event hook.`,
      },
    }),
    helpCenterDomainCutover: {
      customDomain: customHelpDomain || 'help.yourcompany.com',
      redirectsBehavior: `All imported Intercom article and collection URLs (e.g., /en/articles/12345-slug) automatically return HTTP 301 Moved Permanently redirects to the canonical ${serviceName} URLs once published.`,
      setupSteps: [
        `In Desk → Settings → Knowledge → Help Centers, add your custom domain (${customHelpDomain || 'help.yourcompany.com'}) and create the DNS CNAME record shown there.`,
        'Verify imported articles are published so 301 redirects return 301 Moved Permanently on the custom domain.',
      ],
    },
    cutoverChecklist: [
      `1. Verify all Intercom teammates are invited and mapped in ${serviceName}.`,
      '2. Review & publish imported draft Help Center articles so 301 URL redirects go live.',
      '3. Review imported draft Sequences, Outbound campaigns, and Workflows before enabling any of them.',
      '4. Configure Team Inboxes, default routing, office hours, and SLA policies.',
      `5. Switch support email forwarding from Intercom’s inbound address to ${serviceName}’s forwarding address and send the test email. Optionally turn on "Bring in replies sent to Intercom" in Settings → Import from Intercom to catch late customer replies to old Intercom emails.`,
      `6. Swap the live chat widget / iOS integration from Intercom to ${serviceName} on a staging page first, then production.`,
      '7. Run one final idempotent Intercom API delta sync (intercom_start_api_import) right after cutover so zero late messages are missed.',
      '8. Confirm mirrored article images and conversation image attachments load locally before cancelling Intercom.',
    ],
  };
}
