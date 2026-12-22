const scheduling = Object.freeze({
  key: 'scheduling', title: 'Scheduling', category: 'Bookings',
  description: 'Offer workspace appointment slots and confirm reservations directly in Messenger.',
});

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMessengerApps(db, transaction) {
  const isInstalled = db.prepare('SELECT 1 FROM workspace_messenger_apps WHERE workspace_id=? AND app=?');
  const addApp = db.prepare('INSERT OR IGNORE INTO workspace_messenger_apps(workspace_id,app,installed_by,installed_at) VALUES(?,?,?,?)');
  const removeApp = db.prepare('DELETE FROM workspace_messenger_apps WHERE workspace_id=? AND app=?');
  const makeSlot = db.prepare(`INSERT INTO workspace_appointment_slots(workspace_id,start_at,end_at,capacity)
    VALUES(?,?,?,?) ON CONFLICT(workspace_id,start_at,end_at) DO NOTHING RETURNING id`);
  const closeSlot = db.prepare('UPDATE workspace_appointment_slots SET open=? WHERE workspace_id=? AND id=? RETURNING id');
  const slotProjection = `s.id,s.start_at AS startAt,s.end_at AS endAt,s.capacity,s.open,
    (SELECT COUNT(*) FROM workspace_appointment_bookings b WHERE b.workspace_id=s.workspace_id AND b.slot_id=s.id) AS reserved`;
  const slots = db.prepare(`SELECT ${slotProjection} FROM workspace_appointment_slots s
    WHERE s.workspace_id=? ORDER BY s.start_at,s.id`);
  const available = db.prepare(`SELECT id,startAt,endAt FROM (
      SELECT ${slotProjection} FROM workspace_appointment_slots s WHERE s.workspace_id=? AND s.open=1 AND s.start_at>?
    ) WHERE reserved<capacity ORDER BY startAt,id LIMIT 40`);
  const room = db.prepare(`SELECT open,reserved,capacity,startAt FROM
    (SELECT ${slotProjection} FROM workspace_appointment_slots s WHERE s.workspace_id=? AND s.id=?)`);
  const bookingFor = db.prepare(`SELECT b.id,b.slot_id AS slotId,s.start_at AS startAt,s.end_at AS endAt
    FROM workspace_appointment_bookings b JOIN workspace_appointment_slots s ON s.workspace_id=b.workspace_id AND s.id=b.slot_id
    WHERE b.workspace_id=? AND b.document_id=? AND b.version=? AND b.participant=?`);
  const reserve = db.prepare(`INSERT INTO workspace_appointment_bookings(workspace_id,slot_id,document_id,version,participant,contact_id,booked_at)
    VALUES(?,?,?,?,?,?,?)`);
  const reservations = db.prepare(`SELECT b.id,s.start_at AS startAt,s.end_at AS endAt,
      c.name AS customer,json_extract(p.config,'$.title') AS post
    FROM workspace_appointment_bookings b JOIN workspace_appointment_slots s ON s.workspace_id=b.workspace_id AND s.id=b.slot_id
    JOIN engagement_publications p ON p.document_id=b.document_id AND p.version=b.version
    LEFT JOIN contacts c ON c.id=b.contact_id AND c.workspace_id=b.workspace_id
    WHERE b.workspace_id=? ORDER BY b.booked_at DESC,b.id DESC LIMIT 100`);
  const contactReservations = db.prepare(`SELECT b.id,s.start_at AS startAt,s.end_at AS endAt,
      json_extract(p.config,'$.title') AS post
    FROM workspace_appointment_bookings b JOIN workspace_appointment_slots s ON s.workspace_id=b.workspace_id AND s.id=b.slot_id
    JOIN engagement_publications p ON p.document_id=b.document_id AND p.version=b.version
    WHERE b.workspace_id=? AND b.contact_id=?
    ORDER BY s.start_at<=?,s.start_at ASC,b.id ASC LIMIT 20`);
  const contactReservation = db.prepare(`SELECT s.start_at AS startAt
    FROM workspace_appointment_bookings b JOIN workspace_appointment_slots s ON s.workspace_id=b.workspace_id AND s.id=b.slot_id
    WHERE b.workspace_id=? AND b.contact_id=? AND b.id=?`);
  const removeReservation = db.prepare('DELETE FROM workspace_appointment_bookings WHERE workspace_id=? AND contact_id=? AND id=?');
  const installed = async (workspace, key) => key === scheduling.key && Boolean((await isInstalled.get(workspace, key)));

  async function settings(workspace) {
    const enabled = await installed(workspace, scheduling.key);
    return { apps: [{ ...scheduling, installed: enabled }], slots: enabled ? (await slots.all(workspace)) : [],
      reservations: enabled ? (await reservations.all(workspace)) : [] };
  }

  async function install(workspace, user, input, now = Date.now()) {
    if (input?.app !== scheduling.key || typeof input.installed !== 'boolean') fail(400, 'Choose an available app.');
    return transaction(async () => {
      if (input.installed) await addApp.run(workspace, input.app, user, now);
      else await removeApp.run(workspace, input.app);
      return settings(workspace);
    });
  }

  async function requireScheduling(workspace) {
    if (!(await installed(workspace, scheduling.key))) fail(404, 'The Scheduling app is unavailable in this workspace.');
  }

  async function slot(workspace, id, input, now = Date.now()) {
    await requireScheduling(workspace);
    if (id !== undefined) {
      if (typeof input?.open !== 'boolean') fail(400, 'Choose whether to open or close this slot.');
      if (!(await closeSlot.get(Number(input.open), workspace, id))) fail(404, 'This appointment slot is unavailable.');
    } else {
      const { startAt, minutes, capacity } = input ?? {};
      if (!Number.isSafeInteger(startAt) || startAt <= now || startAt > 8.64e15 - 14_400_000
          || !Number.isInteger(minutes) || minutes < 5 || minutes > 240
          || !Number.isInteger(capacity) || capacity < 1 || capacity > 50)
        fail(400, 'Choose a future appointment, a duration of 5 to 240 minutes and a capacity of 1 to 50.');
      if (!(await makeSlot.get(workspace, startAt, startAt + minutes * 60_000, capacity)))
        fail(409, 'This appointment slot already exists.');
    }
    return settings(workspace);
  }

  async function card(workspace, document, version, participant, now) {
    if (!(await installed(workspace, scheduling.key))) return null;
    const booking = participant && (await bookingFor.get(workspace, document, version, participant));
    return { key: scheduling.key, title: 'Schedule a meeting', booking: booking || null,
      slots: booking ? [] : (await available.all(workspace, now)) };
  }

  async function book(workspace, document, version, participant, contact, slot, now) { return transaction(async () => {
    await requireScheduling(workspace);
    if (!Number.isSafeInteger(slot) || slot < 1) fail(400, 'Choose an available appointment.');
    const existing = await bookingFor.get(workspace, document, version, participant);
    if (existing?.slotId === slot) return;
    if (existing) fail(409, 'You already booked an appointment from this message.');
    const roomForBooking = await room.get(workspace, slot);
    if (!roomForBooking?.open || roomForBooking.reserved >= roomForBooking.capacity || roomForBooking.startAt <= now)
      fail(409, 'This appointment is no longer available.');
    await reserve.run(workspace, slot, document, version, participant, contact, now);
  }); }

  async function contactCard(workspace, contact, canCancel, now = Date.now()) {
    if (!(await installed(workspace, scheduling.key))) return null;
    return { title: scheduling.title, canCancel, bookings: (await contactReservations.all(workspace, contact, now))
      .map(row => ({ ...row, canCancel: canCancel && row.startAt > now })) };
  }

  async function cancel(workspace, contact, id, now) { return transaction(async () => {
    await requireScheduling(workspace);
    const booking = await contactReservation.get(workspace, contact, id);
    if (!booking) fail(404, 'This appointment is unavailable for the selected contact.');
    if (booking.startAt <= now) fail(409, 'Only upcoming appointments can be canceled.');
    await removeReservation.run(workspace, contact, id);
  }); }

  return { settings, install, slot, installed, card, book, contactCard, cancel,
    choices: async workspace => (await installed(workspace, scheduling.key)) ? [{ key: scheduling.key, title: scheduling.title }] : [],
  };
}
