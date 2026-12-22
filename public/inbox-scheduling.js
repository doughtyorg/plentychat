const timing = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function renderInboxScheduling(thread, escape) {
  const scheduling = thread.scheduling;
  if (!scheduling) return '';
  return `<section class="thread-details inbox-scheduling" aria-labelledby="inbox-scheduling-title">
    <h3 id="inbox-scheduling-title" tabindex="-1">Scheduling</h3>
    ${scheduling.bookings.length ? `<ul>${scheduling.bookings.map(booking => {
      const start = timing.format(booking.startAt);
      return `<li><div><strong><time datetime="${new Date(booking.startAt).toISOString()}">${escape(start)}</time></strong>
        <small>${escape(booking.post)}</small></div>
        ${booking.canCancel ? `<button type="button" class="button" data-cancel-appointment="${booking.id}"
          aria-label="Cancel appointment on ${escape(start)}">Cancel appointment</button>` : ''}</li>`;
    }).join('')}</ul>` : '<p class="contact-empty">No appointments booked for this contact.</p>'}
    ${scheduling.bookings.some(booking => booking.canCancel) ? '<p class="contact-empty">Canceling an upcoming appointment releases its seat.</p>' : ''}
  </section>`;
}
