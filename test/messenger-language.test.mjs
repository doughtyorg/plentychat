import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { messengerText } from '../public/chat-i18n.js';

test('MSG-015 chooses an enabled browser language and prefers a verified account override', async () => {
  const { messengerLanguage, events, accounts, contacts } = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const first = await messengerLanguage.settings(1);
  assert.equal((await messengerLanguage.widget(1, null, 'es-MX,fr;q=0.7')).locale, 'en');
  const configured = await messengerLanguage.save(1, {
    revision: first.revision, locales: ['en','es','fr'], defaultLocale: 'en',
    welcome: { es: 'Obtén ayuda', fr: 'Bienvenue dans l’assistance' },
  });
  assert.equal((await messengerLanguage.widget(1, null, 'de,es-MX;q=0.8,fr;q=0.5')).welcome, 'Obtén ayuda');
  assert.equal((await messengerLanguage.widget(1, null, 'es-MX;q=0.1,fr-CA;q=0.9')).locale, 'fr');
  assert.equal((await messengerLanguage.widget(1, null, 'es;q=0,ja;q=0.6')).locale, 'en');
  assert.equal(messengerText('es','Search help articles'), 'Buscar artículos de ayuda');
  assert.equal(messengerText('fr','Search help articles'), 'Rechercher des articles d’aide');
  assert.equal(messengerText('es','Powered by PlentyChat'), 'Con la tecnología de PlentyChat');
  assert.equal(messengerText('fr','Powered by PlentyChat'), 'Propulsé par PlentyChat');

  const { key } = await events.changeKey(1, false, true);
  const identity = await events.authenticateMessenger(key);
  await assert.rejects(() => events.issueMessenger(identity, { user_id: 'unavailable', language_override: 'pt' }), { status: 400 });
  assert.equal(await contacts.findExternal(1, 'unavailable'), undefined);
  const firstProof = await events.issueMessenger(identity, { user_id: 'customer', email: 'customer@example.test', language_override: 'fr-CA' });
  const contact = await events.identifyMessenger(1, firstProof.messenger_token);
  assert.equal((await messengerLanguage.widget(1, contact, 'es')).locale, 'fr');
  await events.issueMessenger(identity, { user_id: 'customer' });
  assert.equal((await messengerLanguage.widget(1, contact, 'es')).locale, 'fr');
  const second = await accounts.createWorkspace('Separate workspace', 1);
  assert.equal(await events.identifyMessenger(second.id, firstProof.messenger_token), null);
  assert.equal((await messengerLanguage.widget(second.id, contact, 'es')).locale, 'en');
  await events.issueMessenger(identity, { user_id: 'customer', language_override: null });
  assert.equal((await messengerLanguage.widget(1, contact, 'es')).locale, 'es');
  await assert.rejects(() => messengerLanguage.save(1, { ...configured, revision: 0 }), { status: 412 });
});
