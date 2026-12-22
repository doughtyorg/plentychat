const key = 'bettercom-inbox-language';
const spanish = {
  Inbox:'Bandeja de entrada', Inboxes:'Bandejas de entrada', Pinned:'Fijadas', All:'Todas',
  'All conversations':'Todas las conversaciones', 'Assigned to me':'Asignadas a mí', Unassigned:'Sin asignar',
  Mentions:'Menciones', Following:'Siguiendo', Email:'Correo', 'Team inboxes':'Bandejas de equipo',
  'Teammate inboxes':'Bandejas de compañeros', 'Saved views':'Vistas guardadas', 'Save current view':'Guardar vista actual',
  'Email setup':'Configuración de correo', Availability:'Disponibilidad', 'Workload dashboard':'Panel de carga de trabajo',
  'Conversation fields':'Campos de conversación', 'Closed chat replies':'Respuestas a chats cerrados',
  'Undo send settings':'Configuración para deshacer envíos', 'Inbox tools':'Herramientas de bandeja', 'Personalize Inbox':'Personalizar bandeja',
  'Pin queues':'Fijar colas', 'Pin composer actions':'Fijar acciones del editor', 'Newest activity':'Actividad más reciente',
  'Oldest activity':'Actividad más antigua', 'Longest customer wait':'Mayor tiempo de espera',
  'Shortest customer wait':'Menor tiempo de espera', 'Newest conversation':'Conversación más reciente',
  'Oldest conversation':'Conversación más antigua', 'Highest priority':'Prioridad más alta', 'Lowest priority':'Prioridad más baja',
  'Search conversations':'Buscar conversaciones', 'Search results':'Resultados de búsqueda',
  'Search filters':'Filtros de búsqueda', Assignee:'Responsable', 'Any assignee':'Cualquier responsable',
  Status:'Estado', 'Any status':'Cualquier estado', Priority:'Prioridad', 'Any priority':'Cualquier prioridad',
  None:'Ninguna', Low:'Baja', Medium:'Media', High:'Alta', Urgent:'Urgente', 'Conversation tag':'Etiqueta de conversación',
  'Any tag':'Cualquier etiqueta', Follower:'Seguidor', 'Any follower':'Cualquier seguidor',
  'Started on or after':'Iniciadas desde', 'Started on or before':'Iniciadas hasta',
  'Clear search':'Limpiar búsqueda', Open:'Abiertas', Waiting:'En espera', Closed:'Cerradas', Columns:'Columnas',
  Details:'Detalles', Conversation:'Conversación', 'Team inbox':'Bandeja del equipo', 'No team':'Sin equipo',
  'Claim conversation':'Tomar conversación', 'Conversation tags':'Etiquetas de conversación',
  'Conversation events':'Eventos de conversación', 'Follow conversation':'Seguir conversación',
  'Unfollow conversation':'Dejar de seguir', 'Live chat':'Chat en vivo', Channel:'Canal',
  'Write a reply':'Escribir una respuesta', 'Write an internal note':'Escribir una nota interna',
  'Write an email reply':'Escribir una respuesta por correo', Reply:'Responder', Note:'Nota', Send:'Enviar',
  'Send email':'Enviar correo', 'Add note':'Añadir nota', Close:'Cerrar', Reopen:'Reabrir',
  'Loading conversations…':'Cargando conversaciones…', 'No conversations match your search.':'Ninguna conversación coincide con la búsqueda.',
  'No mentions to show.':'No hay menciones.', 'No followed conversations yet.':'Aún no sigues conversaciones.',
  unread:'sin leer',
};
let language = 'en';
try { if (localStorage.getItem(key) === 'es') language = 'es'; } catch { /* The tab can still choose a language. */ }
export const inboxText = value => language === 'es' ? spanish[value] || value : value;

export function initInboxLanguage(render) {
  const inputs = [...document.querySelectorAll('[data-inbox-language-control]')];
  const textSelectors = [
    '#queues-title', '#pinned-inboxes-title', '.queue-panel .queue-list:not(#pinned-queues) > .queue-link[data-filter] > span:not([class])',
    '.team-queues h3', '#new-inbox-view', '.inbox-management > :is(summary, button)', '#email-setup-button', '#inbox-preferences summary', '#inbox-preferences legend',
    '#sort-menu button', '#inbox-filters summary', '#inbox-search-filters label', '#inbox-search-filters select option',
    '#inbox-clear-search', '.tabs > button', '#inbox-column-menu > summary', '#details-title', '.compose-mode',
  ];
  const labels = [...document.querySelectorAll(textSelectors.join(','))].flatMap(element =>
    [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim())
      .map(node => ({ node, original:node.nodeValue })));
  const search = document.querySelector('#search');
  function apply() {
    for (const input of inputs) input.value = language;
    document.querySelector('#inbox-view').lang=language;
    for (const {node,original} of labels) node.nodeValue=original.replace(original.trim(),inboxText(original.trim()));
    search.placeholder=inboxText('Search conversations');
    search.setAttribute('aria-label',search.placeholder);
  }
  for (const input of inputs) input.addEventListener('change', () => {
    language=input.value;
    try { localStorage.setItem(key,language); } catch { /* Retain the choice for this tab. */ }
    apply();
    render();
  });
  apply();
}
