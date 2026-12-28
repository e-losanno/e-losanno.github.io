// The people to invite and to send sticky notes to.

/** Marks the events that carry a sticky note, among the properties shared by all their copies. */
export const POSTIT_MARK = 'widgetPostit';

const EMAIL = /^[^\s@<>"(),;:\\[\]]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** @returns {string} the address in lower case, '' if it is not one */
export function toEmail(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length <= 254 && EMAIL.test(s) ? s.toLowerCase() : '';
}

/** Addresses written one after the other. @returns {string[]|null} null: one of them is wrong */
export function toEmails(text) {
  const all = text.split(/[\s,;]+/).filter(Boolean).map(toEmail);
  return all.includes('') ? null : [...new Set(all)];
}

/** The people of an event after a change: those that stay keep their answer. */
export function mergeGuests(current, emails) {
  const kept = current.filter((a) => a.self || a.organizer || a.resource || emails.includes(toEmail(a.email)));
  const there = new Set(kept.map((a) => toEmail(a.email)));
  return [...kept, ...emails.filter((e) => !there.has(e)).map((email) => ({ email }))];
}
