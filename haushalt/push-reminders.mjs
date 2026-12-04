import { occursOn, shiftDay } from './public/model.mjs';

const recipients = ['andi', 'elli'];
const minute = 60_000;
const vienna = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function localMinute(time) {
  return vienna.format(time).replace(' ', 'T');
}

function localTimestamp(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
  const utc = Date.parse(value + 'Z');
  if (!Number.isFinite(utc)) return NaN;
  // Vienna uses UTC+1 or UTC+2. During the autumn overlap use the first occurrence.
  return [utc - 120 * minute, utc - 60 * minute].find(time => localMinute(time) === value) ?? NaN;
}

export function reminderTargets(options) {
  const targets = {};
  for (const recipient of recipients) {
    try {
      const url = new URL(options[recipient + '_push_webhook_url']);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
        && !url.search && !url.hash && /^\/api\/webhook\/[A-Za-z0-9_-]+$/.test(url.pathname)) {
        targets[recipient] = url;
      }
    } catch {
      // An empty or invalid URL leaves push disabled for this profile.
    }
  }
  if (targets.andi && targets.elli && targets.andi.pathname === targets.elli.pathname) return {};
  return targets;
}

export function pushStatus(options, profile) {
  const key = profile + '_push_webhook_url';
  if (!options[key]?.trim()) return 'missing';
  if (reminderTargets(options)[profile]) return 'ready';
  if (reminderTargets({ [key]: options[key] })[profile]) return 'duplicate';
  return 'invalid';
}

export function dueReminders(data, now) {
  const day = localMinute(now).slice(0, 10);
  const days = [-1, 0, 1, 2].map(offset => shiftDay(day, offset));
  const result = [];
  function add(kind, entry, recipient, due, message) {
    if (due <= now && due > now - 10 * minute && message.trim()) {
      result.push({ recipient, message, key: JSON.stringify([kind, entry.reminderSourceId ?? entry.id, due, recipient]) });
    }
  }
  for (const task of data.tasks) {
    if (task.done) continue;
    for (const recipient of recipients) {
      const value = task.reminders?.[recipient];
      if (value) add('task', task, recipient, localTimestamp(value), 'Aufgabe: ' + task.title);
    }
  }
  for (const event of data.calendar) {
    for (const occurrence of days.filter(date => occursOn(event, date))) {
      const start = localTimestamp(occurrence + 'T' + (event.time || '09:00'));
      for (const recipient of recipients) {
        const offset = Number(event.reminders?.[recipient]);
        if (offset > 0) add('calendar', event, recipient, start - offset * minute, 'Termin: ' + event.title);
      }
    }
  }
  return result;
}

export async function sendPush(url, message, request = fetch) {
  try {
    const response = await request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.body) await response.body.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export async function dispatchReminders(store, targets, now = Date.now(), request = fetch) {
  const current = store.read();
  if (!current) return;
  for (const item of dueReminders(current.data, now)) {
    const latest = store.read();
    if (latest?.revision !== current.revision) break;
    const target = targets[item.recipient];
    if (!target || !store.claimPush(item.key, now)) continue;
    const accepted = await sendPush(target, item.message, request);
    store.recordPushResult(item.recipient, accepted, now, 'reminder');
    if (!accepted) {
      console.warn('Household reminder webhook did not confirm acceptance for profile ' + item.recipient);
    }
  }
}
