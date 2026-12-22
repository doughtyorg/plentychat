export const homeCards = Object.freeze({
  help: 'Search help articles',
  chat: 'Send us a message',
  messages: 'Messages',
  tickets: 'Tickets',
  survey: 'Surveys',
  checklist: 'Tasks',
  news: 'News',
});

export function homeCard(label, id) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chat-home-help';
  if (id) button.dataset.homeCard = id;
  const text = document.createElement('span');
  text.textContent = label;
  const arrow = document.createElement('span');
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '›';
  button.append(text, arrow);
  return button;
}
