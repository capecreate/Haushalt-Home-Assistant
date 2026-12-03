import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { normalizeHousehold, paymentsPerYear } from './public/model.mjs';

import { ingressProfile, isolateReminders, mergeReminders } from './ingress.mjs';

const ingress = process.env.HAUSHALT_INGRESS === '1';
const options = ingress ? JSON.parse(await readFile('/data/options.json', 'utf8')) : {};
const directory = new URL('./data/', import.meta.url);
const databasePath = process.env.HAUSHALT_DB_PATH;
if (!databasePath) await mkdir(directory, { recursive: true });
const store = createStore(databasePath ?? fileURLToPath(new URL('household.sqlite', directory)));
if (ingress && !store.read()) store.write(0, normalizeHousehold({ calendar: [], tasks: [], shopping: [] }));
const csrfTokens = ingress ? { andi: randomBytes(32).toString('hex'), elli: randomBytes(32).toString('hex') } : {};
const profileLabels = { andi: options.andi_label || 'Person 1', elli: options.elli_label || 'Person 2' };
const origin = 'http://127.0.0.1:4322';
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

function validEntry(entry, kind) {
  if (!entry || typeof entry.id !== 'string' || entry.id.length > 100 || !entry.id
      || typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 160
      || (entry.done !== undefined && typeof entry.done !== 'boolean') || entry.category !== undefined) return false;
  if (kind === 'shopping' || kind === 'taskLists') return true;
  if (kind === 'dishes') return typeof entry.notes === 'string' && entry.notes.length <= 6000;
  if (!people.includes(entry.person)) return false;
  if (kind === 'costs') return Number.isSafeInteger(entry.amountCents)
    && entry.amountCents > 0 && entry.amountCents <= 999999999
    && Object.hasOwn(paymentsPerYear, entry.frequency);
  if (kind === 'calendar' && !date(entry.date)) return false;
  if (kind === 'tasks' && entry.date && !date(entry.date)) return false;
  if (entry.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(entry.time)) return false;
  if (entry.repeat && !['daily', 'weekly', 'monthly', 'yearly'].includes(entry.repeat)) return false;
  if (entry.until && (!date(entry.until) || entry.until < entry.date)) return false;
  return entry.reminders === undefined || (entry.reminders && typeof entry.reminders === 'object'
    && !Array.isArray(entry.reminders) && Object.entries(entry.reminders).every(([person, value]) => {
      if (!['andi', 'elli'].includes(person) || typeof value !== 'string') return false;
      if (kind === 'calendar') return ['15', '30', '60', '1440'].includes(value);
      return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
    }));
}

function validData(data) {
  return data && kinds.every(kind => Array.isArray(data[kind])
    && data[kind].every(entry => validEntry(entry, kind))
    && new Set(data[kind].map(entry => entry.id)).size === data[kind].length)
    && data.taskLists.length > 0
    && data.tasks.every(task => data.taskLists.some(list => list.id === task.listId));
}

function responseState(current, profile) {
  if (!current) return null;
  const data = normalizeHousehold(current.data);
  return profile
    ? { revision: current.revision, data: isolateReminders(data, profile), profile, profileLabels, csrfToken: csrfTokens[profile] }
    : { revision: current.revision, data };
}

async function serveState(request, response, profile) {
  if (request.method === 'GET') {
    const current = store.read();
    return json(response, 200, responseState(current, profile));
  }
  if (request.method !== 'PUT') return json(response, 405, null);
  const sameOrigin = ingress
    ? request.headers['x-haushalt-csrf'] === csrfTokens[profile]
    : request.headers.origin === origin;
  if (!sameOrigin || request.headers['content-type'] !== 'application/json') {
    return json(response, 403, null);
  }
  let raw = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 2_000_000) {
      json(response, 413, null);
      return;
    }
  }
  let input;
  try { input = JSON.parse(raw); } catch { return json(response, 400, null); }
  if (!Number.isSafeInteger(input?.revision) || input.revision < 0 || !validData(input.data)) {
    return json(response, 400, null);
  }
  const data = normalizeHousehold(Object.fromEntries(kinds.map(kind => [kind, input.data[kind]])));
  const next = store.write(input.revision, profile ? mergeReminders(data, store.read().data, profile) : data);
  return json(response, next ? 200 : 409, responseState(next, profile));
}

createServer(async (request, response) => {
  const profile = ingress ? ingressProfile(request.socket.remoteAddress, request.headers['x-remote-user-id'], options) : null;
  if (ingress ? !profile : request.headers.host !== new URL(origin).host) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Für dieses Konto ist Haushalt nicht freigegeben.');
    return;
  }
  const path = request.url.split('?')[0];
  try {
    if (path === '/api/state') {
      await serveState(request, response, profile);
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
    if (!response.headersSent) response.writeHead(500).end();
    else response.destroy();
  }
}).listen(ingress ? 8099 : 4322, ingress ? '0.0.0.0' : '127.0.0.1', () => console.log(ingress ? 'Haushalt ingress listening on port 8099' : origin));
