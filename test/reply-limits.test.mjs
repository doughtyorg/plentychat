import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { replyLength, replyTextLimit } from '../public/reply-limits.js';

test('a reply counts against what its channel can carry', () => {
  assert.deepEqual(replyLength('é'.repeat(3), 'chat'), { used: 3, max: replyTextLimit, unit: 'characters' });
  assert.deepEqual(replyLength('é'.repeat(3), 'email'), { used: 3, max: replyTextLimit, unit: 'characters' });
  assert.deepEqual(replyLength('é'.repeat(3), undefined), { used: 3, max: replyTextLimit, unit: 'characters' });
  assert.deepEqual(replyLength('é'.repeat(3), 'instagram'), { used: 6, max: 1000, unit: 'bytes' });
  assert.equal(replyLength('', 'facebook').max, 2000);
  assert.equal(replyLength('', 'whatsapp').max, 4000);
  assert.equal(replyLength('', 'sms').max, 1600);
});

test('the reply boxes accept as much as the server does', async () => {
  const desk = await readFile(new URL('../public/desk.html', import.meta.url), 'utf8');
  const box = pattern => Number(pattern.exec(desk)?.[1]);
  assert.equal(box(/<textarea id="reply"[^>]*maxlength="(\d+)"/), replyTextLimit);
  assert.equal(box(/<dialog id="email-side-dialog"[\s\S]*?<textarea name="message"[^>]*maxlength="(\d+)"/), replyTextLimit);
  assert.equal(box(/<textarea name="message" rows="6" maxlength="(\d+)"/), replyTextLimit);
  assert.equal(box(/<textarea name="body" rows="6" maxlength="(\d+)" placeholder="Write the response/), replyTextLimit);
  const ticket = await readFile(new URL('../public/mobile-ticket-replies.js', import.meta.url), 'utf8');
  assert.match(ticket, new RegExp(`maxlength="${replyTextLimit}"`));
  const limited = await readFile(new URL('../public/workspace-teammates.js', import.meta.url), 'utf8');
  assert.match(limited, new RegExp(`<textarea name="note" required maxlength="${replyTextLimit}"`));
});
