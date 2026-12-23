import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dispatchReminders, reminderTargets, sendPush, pushStatus } from './push-reminders.mjs';
import { createStore } from './store.mjs';
import { refreshSchoolHolidays } from './school-holidays.mjs';
import { normalizeHousehold, paymentsPerYear, validAttachments, maxAttachmentBytes, maxAttachments, validCalendarEndTime } from './public/model.mjs';

import { ingressProfile, isolateReminders, mergeReminders } from './ingress.mjs';
import { advanceRecurringTask, dateKey, retainCompletedTasks, retainRecentCompleted } from './public/model.mjs';

const ingress = process.env.HAUSHALT_INGRESS === '1';
const options = ingress ? JSON.parse(await readFile('/data/options.json', 'utf8')) : {};
const directory = new URL('./data/', import.meta.url);
const databasePath = process.env.HAUSHALT_DB_PATH;
if (!databasePath) await mkdir(directory, { recursive: true });
const store = createStore(databasePath ?? fileURLToPath(new URL('household.sqlite', directory)));
if (ingress && !store.read()) store.write(0, normalizeHousehold({ calendar: [], tasks: [], shopping: [] }));
const existing = store.read();
if (existing && attachmentReferences(existing.data).some(file => typeof file.content === 'string')) {
  const migrate = kind => existing.data[kind].map(entry => ({
    ...entry,
    ...(entry.attachments && { attachments: entry.attachments.map(file => typeof file.content === 'string'
      ? { name: file.name, id: store.addAttachment(Buffer.from(file.content, 'base64')) }
      : file) }),
  }));
  store.write(existing.revision, { ...existing.data, calendar: migrate('calendar'), tasks: migrate('tasks') });
}
const initialState = store.read();
if (initialState) {
  const data = normalizeHousehold(initialState.data);
  const shopping = retainRecentCompleted(data.shopping);
  const tasks = retainCompletedTasks(data.tasks, data.taskLists);
  if (shopping.length < data.shopping.length || tasks.length < data.tasks.length) {
    store.write(initialState.revision, { ...data, shopping, tasks });
  }
}
const csrfTokens = ingress ? { andi: randomBytes(32).toString('hex'), elli: randomBytes(32).toString('hex') } : {};
const profileLabels = { andi: options.andi_label || 'Person 1', elli: options.elli_label || 'Person 2' };
const origin = 'http://127.0.0.1:4322';
if (ingress) {
  const checkSchoolHolidays = () => refreshSchoolHolidays(store).catch(() => console.warn('School holiday cache could not be updated'));
  void checkSchoolHolidays();
  setInterval(checkSchoolHolidays, 24 * 60 * 60 * 1000).unref();
}

const pushTargets = reminderTargets(options);
let dispatchRunning = false;
if (ingress && Object.keys(pushTargets).length) {
  async function checkReminders() {
    if (dispatchRunning) return;
    dispatchRunning = true;
    try {
      await dispatchReminders(store, pushTargets);
    } catch {
      console.warn('Household reminder check failed');
    } finally {
      dispatchRunning = false;
    }
  }
  const prunePush = () => store.prunePushClaims(Date.now() - 30 * 24 * 60 * 60 * 1000);
  prunePush();
  setInterval(prunePush, 24 * 60 * 60 * 1000).unref();
  void checkReminders();
  setInterval(checkReminders, 30_000).unref();
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.mjs', ['app.mjs', 'text/javascript']],
  ['/model.mjs', ['model.mjs', 'text/javascript']],
  ['/public-dates.mjs', ['public-dates.mjs', 'text/javascript']],
]);

function json(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }).end(JSON.stringify(value));
}

const kinds = ['calendar', 'tasks', 'shopping', 'taskLists', 'dishes', 'costs'];
const people = ['andi', 'elli', 'shared'];
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString().slice(0, 10) === value;

function validEntry(entry, kind, existing) {
  if (!entry || typeof entry.id !== 'string' || entry.id.length > 100 || !entry.id
      || typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 160
      || (entry.done !== undefined && typeof entry.done !== 'boolean') || entry.category !== undefined) return false;
  if (kind === 'shopping') return true;
  if (kind === 'taskLists') return entry.type === undefined || ['tasks', 'checklist'].includes(entry.type);
  if (kind === 'dishes') return typeof entry.notes === 'string' && entry.notes.length <= 6000
    && (entry.attachments === undefined || validAttachments(entry.attachments));
  if ((kind === 'calendar' || kind === 'tasks')
    && ((entry.notes !== undefined && (typeof entry.notes !== 'string' || entry.notes.length > 6000))
      || (entry.attachments !== undefined && !validEntryAttachments(entry.attachments, existing?.get(entry.id))))) return false;
  if (!people.includes(entry.person)) return false;
  if (kind === 'costs') return Number.isSafeInteger(entry.amountCents)
    && entry.amountCents > 0 && entry.amountCents <= 999999999
    && (entry.costCategory === undefined || (typeof entry.costCategory === 'string' && entry.costCategory.length <= 60))
    && Object.hasOwn(paymentsPerYear, entry.frequency)
    && (entry.contribution === undefined || (entry.contribution === true && entry.person !== 'shared' && entry.frequency === 'monthly'));
  if (kind === 'calendar') {
    if (!date(entry.date)) return false;
    if (!validCalendarEndTime(entry.time, entry.endTime)) return false;
    if (entry.birthday !== undefined && typeof entry.birthday !== 'boolean') return false;
    if (entry.birthday && (entry.time || entry.repeat !== 'yearly' || entry.until)) return false;
    if (entry.birthYear !== undefined && (!entry.birthday || (entry.birthYear === null
      ? !entry.date.startsWith('0004-')
      : !Number.isInteger(entry.birthYear) || entry.birthYear < 1 || entry.birthYear !== Number(entry.date.slice(0, 4))
        || entry.date > new Date().toISOString().slice(0, 10)))) return false;
    if (entry.excludedDates !== undefined && (!Array.isArray(entry.excludedDates) || !entry.excludedDates.every(date))) return false;
    if (entry.originalDate !== undefined && !date(entry.originalDate)) return false;
    if (entry.reminderSourceId !== undefined && (typeof entry.reminderSourceId !== 'string' || entry.reminderSourceId.length > 100)) return false;
    if (entry.seriesId !== undefined && (typeof entry.seriesId !== 'string' || entry.seriesId === entry.id)) return false;
  }
  if (kind === 'tasks' && entry.date && !date(entry.date)) return false;
  if (entry.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.time)) return false;
  if (entry.repeat && !['daily', 'weekly', 'monthly', 'yearly'].includes(entry.repeat)) return false;
  if (kind === 'tasks' && entry.repeat && !date(entry.date)) return false;
  if (entry.until && (!date(entry.until) || entry.until < entry.date)) return false;
  return entry.reminders === undefined || (entry.reminders && typeof entry.reminders === 'object'
    && !Array.isArray(entry.reminders) && Object.entries(entry.reminders).every(([person, value]) => {
      if (!['andi', 'elli'].includes(person) || typeof value !== 'string') return false;
      if (kind === 'calendar') return ['15', '30', '60', '1440'].includes(value);
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
    }));
}

function validEntryAttachments(files, previous) {
  if (validAttachments(files)) return true;
  return previous?.length > maxAttachments && validAttachments(files, previous.length)
    && files.every(file => previous.some(old => old.id === file.id && old.name === file.name));
}

function attachmentReferences(data) {
  return [...data.calendar, ...data.tasks, ...(data.dishes ?? [])].flatMap(entry => entry.attachments ?? []);
}

function validData(data, previous) {
  return data && kinds.every(kind => {
    const existing = (kind === 'calendar' || kind === 'tasks') && new Map((previous?.[kind] ?? []).map(entry => [entry.id, entry.attachments]));
    return Array.isArray(data[kind]) && data[kind].every(entry => validEntry(entry, kind, existing || null))
      && new Set(data[kind].map(entry => entry.id)).size === data[kind].length;
  })
    && data.taskLists.length > 0
    && ['andi', 'elli'].every(person => data.costs.filter(cost => cost.contribution && cost.person === person).length <= 1)
    && data.tasks.every(task => data.taskLists.some(list => list.id === task.listId))
    && attachmentReferences(data).every(file => store.hasAttachment(file.id));
}

function responseState(current, profile) {
  if (!current) return null;
  const data = normalizeHousehold(current.data);
  return profile
    ? { revision: current.revision, data: isolateReminders(data, profile), profile, profileLabels, pushStatus: pushStatus(options, profile), lastPush: store.readPushResult(profile), csrfToken: csrfTokens[profile] }
    : { revision: current.revision, data };
}

function canWrite(request, profile) {
  return ingress ? request.headers['x-haushalt-csrf'] === csrfTokens[profile] : request.headers.origin === origin;
}

async function serveAttachment(request, response, profile, id) {
  if (request.method === 'GET' && id) {
    const current = store.read();
    const reference = current && attachmentReferences(current.data).find(file => file.id === id);
    const content = reference && store.readAttachment(id);
    if (!content) return json(response, 404, null);
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Content-Length': content.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }).end(content);
    return;
  }
  if (request.method !== 'POST' || id) return json(response, 405, null);
  if (!canWrite(request, profile) || request.headers['content-type'] !== 'application/octet-stream') return json(response, 403, null);
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxAttachmentBytes) tooLarge = true;
    if (!tooLarge) chunks.push(chunk);
  }
  if (tooLarge) return json(response, 413, null);
  if (!size) return json(response, 400, null);
  return json(response, 201, { id: store.addAttachment(Buffer.concat(chunks, size)) });
}

async function serveState(request, response, profile, reject) {
  if (request.method === 'GET') {
    const current = store.read();
    return json(response, 200, responseState(current, profile));
  }
  if (request.method !== 'PUT') return reject(405, 'method_not_allowed');
  if (!canWrite(request, profile)) return reject(403, 'write_authorization_rejected');
  if (request.headers['content-type'] !== 'application/json') return reject(403, 'unexpected_content_type');
  let raw = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 24_000_000) {
      return reject(413, 'request_too_large');
    }
  }
  let input;
  try { input = JSON.parse(raw); } catch { return reject(400, 'invalid_json'); }
  const current = store.read();
  if (!Number.isSafeInteger(input?.revision) || input.revision < 0) return reject(400, 'invalid_revision');
  if (!validData(input.data, current?.data)) return reject(400, 'invalid_household_data');
  const data = normalizeHousehold(Object.fromEntries(kinds.map(kind => [kind, input.data[kind]])));
  const previous = current && normalizeHousehold(current.data);
  const merged = profile ? mergeReminders(data, current.data, profile) : data;
  const today = dateKey(new Date());
  const completed = new Set(previous?.tasks.filter(task => task.done).map(task => task.id));
  merged.shopping = retainRecentCompleted(merged.shopping, previous?.shopping);
  merged.tasks = retainCompletedTasks(merged.tasks.map(task => completed.has(task.id) ? task : advanceRecurringTask(task, today)),
    merged.taskLists, previous?.tasks);
  const next = store.write(input.revision, merged);
  return json(response, next ? 200 : 409, responseState(next, profile));
}

const requestAreas = new Map([
  ['/api/state', 'state'],
  ['/api/calendar-preferences', 'calendar-preferences'],
  ['/api/school-holidays', 'school-holidays'],
  ['/api/push-test', 'push-test'],
]);

createServer(async (request, response) => {
  const path = request.url.split('?')[0];
  const area = requestAreas.get(path) ?? (path.startsWith('/api/attachments') ? 'attachments' : path.startsWith('/api/') ? 'api' : 'assets');
  const method = ['GET', 'POST', 'PUT'].includes(request.method) ? request.method : 'other';
  const requestId = randomUUID();
  const started = performance.now();
  let reason;
  const reject = (status, code) => {
    reason = code;
    return json(response, status, null);
  };
  response.setHeader('X-Haushalt-Request-ID', requestId);
  const logFailure = status => {
    const level = typeof status === 'number' && status >= 500 ? 'error' : 'warn';
    console[level](JSON.stringify({ time: new Date().toISOString(), level, event: 'request_failed', requestId, area, method, status,
      reason, durationMs: Math.round(performance.now() - started) }));
  };
  response.once('finish', () => {
    if (response.statusCode >= 400 && response.statusCode !== 409) logFailure(response.statusCode);
  });
  response.once('close', () => {
    if (!response.writableFinished) logFailure('disconnected');
  });
  const profile = ingress ? ingressProfile(request.socket.remoteAddress, request.headers['x-remote-user-id'], options) : null;
  if (ingress ? !profile : request.headers.host !== new URL(origin).host) {
    reason = 'request_access_denied';
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Für dieses Konto ist Haushalt nicht freigegeben.');
    return;
  }
  try {
    if (path === '/api/state') {
      await serveState(request, response, profile, reject);
      return;
    }
    if (path === '/api/calendar-preferences') {
      const { searchParams } = new URL(request.url, origin);
      const account = profile ?? searchParams.get('profile');
      if (!['andi', 'elli'].includes(account)) return json(response, 400, null);
      if (request.method === 'GET') return json(response, 200, store.readCalendarPreferences(account));
      if (request.method !== 'POST') return json(response, 405, null);
      if (!canWrite(request, profile)) return json(response, 403, null);
      const name = searchParams.get('name');
      const visible = searchParams.get('visible');
      if (!['birthdays', 'holidays', 'vacations', 'tasks'].includes(name) || !['true', 'false'].includes(visible)) return json(response, 400, null);
      store.writeCalendarPreference(account, name, visible === 'true');
      return json(response, 200, null);
    }
    if (path === '/api/school-holidays' && request.method === 'GET') {
      json(response, 200, Object.values(store.readSchoolHolidays().years).flat());
      return;
    }
    if (path === '/api/push-test' && request.method === 'POST') {
      if (!profile || !canWrite(request, profile) || !pushTargets[profile]) {
        json(response, 403, null);
        return;
      }
      const now = Date.now();
      if (!store.claimPush('test:' + profile + ':' + Math.floor(now / 60_000), now)) {
        json(response, 429, null);
        return;
      }
      const accepted = await sendPush(pushTargets[profile], 'Push-Test');
      store.recordPushResult(profile, accepted, now, 'test');
      json(response, accepted ? 200 : 502, { lastPush: store.readPushResult(profile) });
      return;
    }
    const attachmentPath = /^\/api\/attachments(?:\/([a-f0-9]{64}))?$/.exec(path);
    if (attachmentPath) {
      await serveAttachment(request, response, profile, attachmentPath[1]);
      return;
    }
    const asset = assets.get(path);
    if (!asset || request.method !== 'GET') {
      response.writeHead(404).end();
      return;
    }
    const [file, type] = asset;
    const body = await readFile(new URL('./public/' + file, import.meta.url));
    response.writeHead(200, {
      'Content-Type': type + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors " + (ingress ? "'self'" : "'none'"),
      'X-Content-Type-Options': 'nosniff',
    }).end(body);
  } catch {
    reason = 'server_error';
    if (!response.headersSent) response.writeHead(500).end();
    else response.destroy();
  }
}).listen(ingress ? 8099 : 4322, ingress ? '0.0.0.0' : '127.0.0.1', () => console.log(ingress ? 'Haushalt ingress listening on port 8099' : origin));
