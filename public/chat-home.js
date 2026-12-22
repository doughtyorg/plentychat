import { homeCard, homeCards } from './messenger-home-cards.js';
import { chatText } from './chat-i18n.js';
import { conversationItem } from './chat-messages-space.js';

// Home is always the Messenger's first space, as in Intercom's: until a workspace customizes it, it offers
// "Send us a message" and "Search help articles". The customer's latest open (or recently closed) conversation
// sits on top of it, and conversations open from it as full-screen views with a way back.
const defaultCards = ['chat', 'help'];
const recentEvery = 6_000;
// As in Intercom's, a conversation closed in the last week stays on Home, so its last reply and rating are easy to find.
const closedRecentFor = 7 * 24 * 60 * 60 * 1000;

export function initChatHome({ request, goChat, canLand, startConversation, openConversation, landInConversation }) {
  const widget = document.querySelector('.chat-card');
  const panel = document.querySelector('#widget-home-space');
  const title = document.querySelector('#widget-home-title');
  const welcomeTitle = document.querySelector('#welcome-title');
  const list = document.querySelector('#widget-home-cards');
  const recent = document.querySelector('#widget-home-recent');
  const recentList = recent.querySelector('ul');
  const home = document.querySelector('#choose-home-space');
  const nav = document.querySelector('.chat-spaces');
  // Intercom's order until a workspace sets its own: Home, Messages, then the rest.
  const tabs = {
    messages: '#choose-messages-space', tickets: '#choose-ticket-space', help: '#choose-help-space',
    survey: '#choose-engagement-survey', checklist: '#choose-engagement-checklist', news: '#choose-engagement-news',
  };
  const controls = Object.fromEntries(Object.entries(tabs).map(([key, selector]) => [key, document.querySelector(selector)]));
  const spaces = { home, ...controls };
  let config = {};
  let drawn = '';
  let generation = 0;
  let recentShown;
  let recentAt = 0;

  function renderCards() {
    // Until Home is customized its heading is the Messenger's welcome line ("How can we help?" or the workspace's own).
    const heading = config.enabled ? config.title : welcomeTitle.textContent;
    if (title.textContent !== heading) title.textContent = heading;
    const visible = (config.enabled ? config.cards : defaultCards)
      .filter(id => id === 'chat' || (!controls[id].hidden && !controls[id].hasAttribute('data-layout-hidden')));
    const snapshot = document.documentElement.lang + ':' + visible.join(',');
    if (snapshot === drawn) return;
    drawn = snapshot;
    list.replaceChildren(...visible.map(id => {
      const button = homeCard(chatText(homeCards[id]), id);
      button.addEventListener('click', () => id === 'chat' ? startConversation() : controls[id].click());
      return button;
    }));
  }

  async function refreshRecent(force = false) {
    if (panel.hidden || (!force && Date.now() - recentAt < recentEvery)) return;
    recentAt = Date.now();
    const current = generation;
    try {
      const response = await request('messages');
      if (!response.ok || current !== generation) return;
      const { threads } = await response.json();
      const latest = threads.find(thread => thread.status !== 'resolved') ||
        threads.find(thread => Date.now() - Date.parse(thread.updatedAt) < closedRecentFor) || null;
      const snapshot = JSON.stringify([document.documentElement.lang, latest]);
      if (snapshot === recentShown) return;
      recentShown = snapshot;
      recent.hidden = !latest;
      recentList.replaceChildren(...(latest ? [conversationItem(latest)] : []));
    } catch { /* Home still offers Messages and a new conversation. */ }
  }

  function syncSpace() {
    const showing = widget.dataset.space === 'home';
    panel.hidden = !showing;
    home.setAttribute('aria-pressed', String(showing));
    if (showing) void refreshRecent(true);
  }

  function open(focus = true) {
    goChat();
    widget.dataset.space = 'home';
    syncSpace();
    if (focus) title.focus();
  }

  home.addEventListener('click', () => open());
  recentList.addEventListener('click', event => {
    const button = event.target.closest('[data-conversation-id]');
    if (button) openConversation(Number(button.dataset.conversationId));
  });
  new MutationObserver(syncSpace).observe(widget, { attributeFilter: ['data-space'] });
  new MutationObserver(renderCards).observe(nav, { subtree: true, attributeFilter: ['hidden'] });
  // An uncustomized Home takes its heading from the Messenger's welcome line, which follows the language.
  new MutationObserver(renderCards).observe(welcomeTitle, { childList: true, characterData: true, subtree: true });

  function arrange(layout) {
    const listed = layout?.spaces ?? Object.keys(spaces);
    const ids = listed.includes('home') ? listed : ['home', ...listed];
    for (const id of [...ids, ...Object.keys(spaces).filter(key => !ids.includes(key))]) {
      spaces[id].toggleAttribute('data-layout-hidden', !ids.includes(id));
      nav.append(spaces[id]);
    }
  }

  async function reset() {
    const current = ++generation;
    config = {};
    arrange();
    drawn = '';
    recentShown = undefined;
    recent.hidden = true;
    recentList.replaceChildren();
    renderCards();
    // Land on Home at once; a workspace that opens straight to the conversation moves on once its settings arrive.
    if (canLand()) open(false);
    try {
      const response = await request('home');
      if (!response.ok) return;
      const settings = await response.json();
      if (current !== generation) return;
      config = settings;
      arrange(config.layout);
      renderCards();
      if (config.layout?.landing === 'chat' && widget.dataset.space === 'home' && canLand()) landInConversation();
    } catch { /* Home's default cards remain available when its settings cannot be loaded. */ }
  }
  return { reset, refresh: () => void refreshRecent(), refreshLanguage: () => {
    renderCards();
    recentShown = undefined;
    void refreshRecent(true);
  } };
}
