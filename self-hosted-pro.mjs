// Pro on a self-hosted server: $49/month per workspace, the same as on plentychat.co. A workspace is on Pro while it
// has a signed license that hasn't expired (license-token.mjs), so nothing else in the database can turn Pro on. The
// license names this server's address (SUPPORT_ORIGIN), so a copy of the database on another server isn't on Pro too:
// there, an owner can move the license with the Upgrade button. Each renewal also brings a random value to send with the
// next one (`turn`), so two servers that both claim the address can't keep renewing one license.
//
// The AI engine isn't part of the public code. plentychat.co sends it, signed, to a server with a paid license, and it
// is kept in the database. The server contacts plentychat.co only for a workspace that has started an upgrade, and
// sends just the license, the workspace's number, the server's address (to come back to) and its version.
import { randomBytes, randomUUID } from 'node:crypto';
import { hasPro, version } from './edition.mjs';
import { licenseCovers, licensePublicKey, readLicense, readPublicKey, signedBy } from './license-token.mjs';

const renewEvery = 86_400_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// The address the license is for: HTTPS, or this computer in a test.
function ownAddress(value, test) {
  try {
    const { origin, protocol, hostname } = new URL(value);
    return protocol === 'https:' || test && hostname === '127.0.0.1' ? origin : null;
  } catch {
    return null;
  }
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['auditSystem']} auditSystem
 */
export function openSelfHostedPro(db, transaction, audit, auditSystem, { env = process.env, log = console } = {}) {
  // Tests use a license server of their own: only in the private repository (never in the public one, where it would
  // turn on Pro for free), only outside production, and only at a loopback address.
  const stub = hasPro && env.NODE_ENV !== 'production' && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(env.SUPPORT_LICENSE_SERVER ?? '');
  const service = stub ? env.SUPPORT_LICENSE_SERVER : 'https://plentychat.co';
  const publicKey = readPublicKey(stub && env.SUPPORT_LICENSE_PUBLIC_KEY || licensePublicKey);
  const address = ownAddress(env.SUPPORT_ORIGIN, stub);

  const find = db.prepare(`SELECT workspace_id AS workspace, license, secret, token, elsewhere, turn, known_pro AS knownPro, past_due AS pastDue, can_manage AS canManage,
    renews_at AS renewsAt, ends_at AS endsAt, checked_at AS checkedAt FROM pro_licenses WHERE workspace_id = ?`);
  const add = db.prepare('INSERT INTO pro_licenses(workspace_id, license, secret) VALUES (?, ?, ?) ON CONFLICT(workspace_id) DO NOTHING');
  const save = db.prepare(`UPDATE pro_licenses SET token = CASE WHEN ? THEN token ELSE ? END, elsewhere = ?, turn = COALESCE(?, turn), past_due = ?, can_manage = ?, renews_at = ?, ends_at = ?, checked_at = ?
    WHERE workspace_id = ?`);
  const startCheckout = db.prepare('UPDATE pro_licenses SET checkout_at = ?, turn = COALESCE(?, turn) WHERE workspace_id = ?');
  const saveTurn = db.prepare('UPDATE pro_licenses SET turn = COALESCE(?, turn) WHERE workspace_id = ?');
  const savePlan = db.prepare('UPDATE pro_licenses SET known_pro = ? WHERE workspace_id = ? AND known_pro <> ?');
  // Every license once a day; one that another copy of this server uses, every hour; and in the day after a payment page
  // was opened, an unpaid one each time.
  const due = db.prepare('SELECT workspace_id AS workspace FROM pro_licenses WHERE checked_at < ? OR elsewhere = ? AND checked_at < ? OR token IS NULL AND checkout_at > ? ORDER BY workspace_id');
  const findEngine = db.prepare('SELECT signature, code FROM pro_engine WHERE version = ?');
  const engineSignature = db.prepare('SELECT signature FROM pro_engine WHERE version = ?');
  const dropEngines = db.prepare('DELETE FROM pro_engine');
  const addEngine = db.prepare('INSERT INTO pro_engine(version, signature, code) VALUES (?, ?, ?)');

  // Checking a signature on every page view would add up, so each token's answer is kept.
  const read = new Map();
  function claimsOf(token) {
    if (!read.has(token)) {
      if (read.size >= 1000) read.clear();
      read.set(token, readLicense(token, publicKey));
    }
    return read.get(token);
  }
  const covers = (row, now = Date.now()) => {
    const claims = row?.token ? claimsOf(row.token) : null;
    return claims?.license === row?.license && claims?.origin === address && licenseCovers(claims, row?.workspace, now);
  };
  const isActive = async workspace => covers(await find.get(workspace));

  async function call(action, row, input = {}, timeout = 30_000) {
    let response, data;
    try {
      response = await fetch(`${service}/api/licenses/${action}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + row.secret }, body: JSON.stringify({ license: row.license, origin: address, ...input }) });
      data = await response.json();
    } catch {
      fail(502, 'PlentyChat’s license service couldn’t be reached. Check that this server can open https://plentychat.co, then try again.');
    }
    if (!response.ok) fail(502, typeof data?.error === 'string' ? data.error : 'PlentyChat’s license service couldn’t answer. Try again in a moment.');
    return data;
  }

  // Asks plentychat.co for the workspace's current license. When it can't be reached, the license already here goes on
  // until it expires. One at a time for a workspace, so an older answer can't replace a newer one.
  const refreshing = new Map(); // by workspace: its last refresh or checkout
  const asking = new Set(); // workspaces whose Billing page is asking now
  /** @template T @param {number} workspace @param {() => Promise<T>} work @returns {Promise<T>} */
  function inTurn(workspace, work) {
    const last = refreshing.get(workspace);
    const next = (async () => {
      try { await last; } catch { /* its own caller hears about it */ }
      return work();
    })();
    refreshing.set(workspace, next);
    return next;
  }
  const refresh = (workspace, actor = null, options = {}) => inTurn(workspace, () => refreshNow(workspace, actor, options));
  async function refreshNow(workspace, actor = null, { closing = false, timeout = undefined } = {}) {
    const row = await find.get(workspace);
    if (!row) return summary(workspace);
    const answer = await call('refresh', row, { ...(row.turn && { turn: row.turn }), ...(closing && { closing }) }, timeout);
    if (answer.active) {
      const claims = readLicense(answer.token, publicKey);
      if (claims?.license !== row.license || claims.origin !== address || !licenseCovers(claims, workspace)) fail(502, 'PlentyChat’s license service sent a license this server can’t use.');
    }
    const time = value => Number.isSafeInteger(value) ? value : null;
    // Another copy of this server holds the license now. The one saved here runs out by itself, unless that copy goes quiet.
    const refused = !answer.active && answer.elsewhere === address;
    await transaction(async () => {
      await save.run(refused ? 1 : 0, answer.active ? answer.token : null, typeof answer.elsewhere === 'string' ? answer.elsewhere : null, answer.active && typeof answer.turn === 'string' ? answer.turn : null, answer.pastDue ? 1 : 0, answer.canManage ? 1 : 0, time(answer.renewsAt), time(answer.endsAt), Date.now(), workspace);
    });
    await notePlan(workspace, actor);
    // The engine can also be fetched when the agent first needs it, so a problem here doesn't undo the upgrade.
    if (answer.active) await ensureEngine(row).catch(error => log.warn(`The Pro AI engine couldn’t be downloaded yet: ${error.message}`));
    return { ...await summary(workspace), ...(closing && { paidElsewhere: answer.paying && answer.elsewhere }) };
  }

  // Writes a change of plan to the activity log, also when a license here ran out or renewed and nobody was there.
  async function notePlan(workspace, actor = null) {
    const row = await find.get(workspace);
    const pro = covers(row);
    if (!row || pro === (row.knownPro === 1)) return;
    /** @type {[string, string, string]} */
    const change = pro ? ['Moved to Pro', 'Plan', 'Pro'] : ['Moved to Free', 'Plan', 'Free'];
    await transaction(async () => {
      if ((await savePlan.run(pro ? 1 : 0, workspace, pro ? 1 : 0)).changes)
        await (actor === null ? auditSystem(workspace, ...change) : audit(workspace, actor, ...change));
    });
  }

  async function summary(workspace) {
    const row = await find.get(workspace);
    const pro = covers(row);
    return { plan: pro ? 'pro' : 'free', complimentary: false, pastDue: pro && row.pastDue === 1,
      renewsAt: pro ? row.renewsAt : null, endsAt: pro ? row.endsAt : null, canManage: row?.canManage === 1,
      ...(!pro && row?.elsewhere && { elsewhere: row.elsewhere }), ...(row?.elsewhere && row.elsewhere === address && { copied: true }),
      // Another copy of this server holds the license: Pro stops here on this day unless it's moved back.
      ...(pro && row.elsewhere && { stopsAt: claimsOf(row.token).expiresAt }) };
  }

  let downloading = null;
  async function ensureEngine(row) {
    if (await engineSignature.get(version)) return;
    downloading ??= (async () => {
      const { code, signature } = await call('engine', row, { version });
      if (typeof code !== 'string' || !signedBy(`engine:${version}:${code}`, signature, publicKey)) fail(502, 'The AI engine’s signature isn’t right.');
      await transaction(async () => {
        await dropEngines.run();
        await addEngine.run(version, signature, code);
      });
    })().finally(() => { downloading = null; });
    await downloading;
  }

  // The AI runtime server.mjs uses: the licensed engine, loaded the first time an agent answers.
  function runtime(services) {
    let loaded = null;
    const license = async workspace => (await find.get(workspace))?.token ?? null;
    async function engineFor(workspace) {
      const row = await find.get(workspace && typeof workspace === 'object' ? workspace.id : workspace);
      if (!covers(row)) fail(402, 'The AI chatbot needs Pro ($49/month). An owner can upgrade in Settings → Workspace → Billing and usage.');
      loaded ??= (async () => {
        await ensureEngine(row);
        const { code, signature } = await findEngine.get(version);
        if (!signedBy(`engine:${version}:${code}`, signature, publicKey)) {
          await dropEngines.run();
          fail(503, 'The AI engine was damaged. Try again to download it again.');
        }
        const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
        return module.createEngine(services, license);
      })();
      loaded.catch(() => { loaded = null; });
      return loaded;
    }
    return {
      async* runTurn(options) { yield* (await engineFor(options.workspace)).runTurn(options); },
      async scoreTemperament(options) {
        try {
          return await (await engineFor(options.workspace)).scoreTemperament(options);
        } catch {
          return null;
        }
      },
    };
  }

  return {
    isActive, summary, refresh, runtime,
    // The Stripe page where an owner pays for Pro, or null when the workspace turned out to be paid for already (and,
    // when its license was on another server, has now moved here). The license and its secret are made on the first try.
    checkout: (workspace, actor) => inTurn(workspace, async () => {
      requireAddress();
      const existing = await find.get(workspace);
      if (covers(existing) && !existing.elsewhere) fail(409, 'This workspace is already on Pro. Use Manage subscription to change it.');
      await add.run(workspace, randomUUID(), randomBytes(32).toString('base64url'));
      const row = await find.get(workspace);
      const answer = await call('checkout', row, { workspace, ...(row.turn && { turn: row.turn }) });
      const turn = typeof answer.turn === 'string' ? answer.turn : null;
      if (answer.active) {
        await saveTurn.run(turn, workspace);
        await refreshNow(workspace, actor);
        if ((await find.get(workspace)).elsewhere) fail(409, 'This license just moved. Try again in a moment.');
        return null;
      }
      await startCheckout.run(Date.now(), turn, workspace);
      return paymentPage(answer.url);
    }),
    async portal(workspace) {
      requireAddress();
      const row = await find.get(workspace);
      if (!row) fail(409, 'This workspace has no subscription to manage.');
      return paymentPage((await call('portal', row)).url);
    },
    // Paid, then closed the page before coming back: opening Billing finds the subscription.
    // Waits 5 seconds at most, and pages opened meanwhile don't ask again.
    // `changed` runs when the plan did.
    async refreshPending(workspace, changed = async () => {}) {
      const row = await find.get(workspace);
      if (!row || covers(row) || asking.has(workspace)) return;
      asking.add(workspace);
      const asked = (async () => {
        try {
          await refresh(workspace, null, { timeout: 5000 });
          if ((await find.get(workspace))?.knownPro !== row.knownPro) await changed();
        } catch { /* the page shows what's known */ } finally { asking.delete(workspace); }
      })();
      await Promise.race([asked, new Promise(resolve => { setTimeout(resolve, 5000).unref(); })]);
    },
    // Before a workspace is deleted: its subscription as it is now, and no payment page left open. The license's secret
    // goes with the workspace, so afterwards nobody could cancel here.
    async prepareRemoval(workspace) {
      if (!await find.get(workspace)) return;
      const { paidElsewhere } = await refresh(workspace, null, { closing: true });
      if (paidElsewhere) fail(409, `This workspace’s Pro subscription is in use at ${paidElsewhere === address ? 'another copy of this server' : paidElsewhere}. If that server is still running, keep the subscription and this workspace. If this server replaced it, cancel under Billing and usage → Manage subscription, then delete the workspace.`);
    },
    // Renews licenses once a day. One that couldn't be renewed is tried again in the next round.
    async refreshDue(now = Date.now()) {
      const changed = [];
      for (const { workspace } of await due.all(now - renewEvery, address, now - 3_600_000, now - renewEvery)) {
        const before = (await find.get(workspace))?.knownPro;
        try {
          await refresh(workspace);
        } catch (error) {
          log.warn(`The Pro license of workspace ${workspace} couldn’t be renewed: ${error.message}`);
          await notePlan(workspace);
        }
        if (before !== (await find.get(workspace))?.knownPro) changed.push(workspace);
      }
      return changed;
    },
  };

  function requireAddress() {
    if (!address) fail(409, 'Set SUPPORT_ORIGIN to this server’s HTTPS address, such as https://support.example.com, and restart it before upgrading.');
  }

  function paymentPage(url) {
    if (typeof url !== 'string' || !url.startsWith('https://')) fail(502, 'PlentyChat’s license service sent an unexpected address.');
    return url;
  }
}
