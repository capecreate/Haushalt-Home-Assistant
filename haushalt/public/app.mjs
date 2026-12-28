import { publicDatesOn } from './public-dates.mjs';
import { moveOpenTask, calendarTasksOn } from './model.mjs';
import { copyChecklistTasks, searchKey } from './model.mjs';
import { birthdayAge, birthdayDate } from './model.mjs';
import { dateKey, shiftDay, occursOn, calendarEntriesOn, validCalendarEndTime, setReminder, normalizeHousehold, euroCents, fixedCostTotals, monthlyCostCents, batchTitles, maxAttachmentBytes, maxAttachments, validAttachments, mergeIndependentEntries, changeSeriesOccurrence, changeSeriesFrom, changedEditorFields } from './model.mjs';

const $ = selector => document.querySelector(selector);
const today = dateKey(new Date());
const batchLabels = { tasks: 'Aufgaben', dishes: 'Gerichte', shopping: 'Artikel' };
const labels = { today: 'Heute', calendar: 'Kalender', tasks: 'Aufgaben', shopping: 'Einkauf', dishes: 'Gerichte', costs: 'Fixkosten' };
const people = { andi: 'Person 1', elli: 'Person 2', shared: 'Gemeinsam' };
const costLabel = key => key === 'shared' ? 'Haushaltskonto' : key === 'total' ? 'Gesamtkosten' : people[key];
const publicLabels = { holiday: 'Feiertag', vacation: 'Schulferien OÖ', 'due-task': 'Aufgabe' };
const calendarChipLabels = { holiday: 'Feiertag', vacation: 'Ferien' };
const storageKey = 'haushalt-v1';
const seed = {
  calendar: [
    { id: 'walk', title: 'Gemeinsam spazieren', date: today, time: '17:30', person: 'shared' },
    { id: 'training', title: 'Training', date: shiftDay(today, 1), time: '18:00', person: 'andi', repeat: 'weekly' },
    { id: 'coffee', title: 'Kaffee mit Freunden', date: shiftDay(today, 2), time: '15:00', person: 'elli' },
  ],
  tasks: [{ id: 'plants', title: 'Pflanzen gießen', date: today, person: 'elli' }],
  shopping: ['Hafermilch', 'Äpfel', 'Brot'].map((title, index) => ({ id: 'sample-' + index, title })),
};
let data = seed;
let revision = 0;
let csrfToken;
let pushStatus;
let lastPush;
let saving = false;

let view = 'today';
let selected = today;
let taskFilter = false;
let costFilter = 'total';
let costQuery = '';
let costCategoryFilter = '';
let taskQuery = '';
const frequencyLabels = { monthly: 'monatlich', quarterly: 'vierteljährlich', annual: 'jährlich' };
const currency = new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR' });
const euros = cents => currency.format(cents / 100);
let selectedList;
const narrowNavigation = matchMedia('(max-width: 599px)');
const moreNavigation = $('#more-navigation');
const extraNavigation = $('#extra-navigation');
const secondaryViews = [...document.querySelectorAll('[data-view="dishes"], [data-view="costs"]')];

function setMoreNavigation(open) {
  moreNavigation.setAttribute('aria-expanded', String(open));
  extraNavigation.hidden = !open;
}

function adaptNavigation() {
  const narrow = narrowNavigation.matches;
  const restoreFocus = document.activeElement === moreNavigation || secondaryViews.includes(document.activeElement);
  moreNavigation.hidden = !narrow;
  if (narrow) extraNavigation.append(...secondaryViews);
  else moreNavigation.before(...secondaryViews);
  setMoreNavigation(false);
  if (restoreFocus) (narrow ? moreNavigation : secondaryViews[0]).focus();
}

moreNavigation.addEventListener('click', () => setMoreNavigation(extraNavigation.hidden));
narrowNavigation.addEventListener('change', adaptNavigation);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !extraNavigation.hidden) {
    setMoreNavigation(false);
    moreNavigation.focus();
  }
});
document.addEventListener('click', event => {
  if (!event.target.closest('.sidebar') && !extraNavigation.hidden) setMoreNavigation(false);
});
adaptNavigation();

const compactCalendar = matchMedia('(max-width: 699px)');
const narrowCalendar = matchMedia('(max-width: 899px)');
for (const viewport of [compactCalendar, narrowCalendar]) {
  viewport.addEventListener('change', () => { if (view === 'calendar' && revision && !editor.open) render(); });
}
let monthView = true;
let calendarMonth = today;
let calendarDayOpen = false;
let showSchoolVacations = false;
let showHolidays = true;
let showBirthdays = true;
let showCalendarTasks = false;
let additionalVacations = [];

async function loadCalendarPreferences() {
  const profile = $('#profile').value;
  showBirthdays = true;
  showHolidays = true;
  showCalendarTasks = false;
  showSchoolVacations = false;
  try {
    const response = await fetch('api/calendar-preferences?' + new URLSearchParams({ profile }));
    if (!response.ok) return;
    const preferences = await response.json();
    if ($('#profile').value !== profile) return;
    showBirthdays = preferences.birthdays ?? true;
    showHolidays = preferences.holidays ?? true;
    showCalendarTasks = preferences.tasks ?? false;
    showSchoolVacations = preferences.vacations ?? false;
    if (showSchoolVacations) await loadSchoolHolidays();
  } catch {
    // Keep the default filters if preferences cannot be loaded.
  }
}

async function saveCalendarPreference(toggle, name) {
  const profile = $('#profile').value;
  const visible = toggle.checked;
  toggle.disabled = true;
  try {
    const query = new URLSearchParams({ profile, name, visible });
    const response = await fetch('api/calendar-preferences?' + query, {
      method: 'POST',
      headers: csrfToken ? { 'X-Haushalt-CSRF': csrfToken } : {},
    });
    if (!response.ok) throw new Error('Save failed');
    if ($('#profile').value !== profile) return;
    if (name === 'birthdays') showBirthdays = visible;
    else if (name === 'holidays') showHolidays = visible;
    else if (name === 'tasks') showCalendarTasks = visible;
    else {
      showSchoolVacations = visible;
      if (visible) await loadSchoolHolidays();
    }
    if (view === 'calendar') {
      render();
      $('#' + toggle.id)?.focus();
    }
  } catch {
    toggle.checked = !visible;
    announce('Die Kalenderanzeige konnte nicht gespeichert werden.');
  } finally {
    toggle.disabled = false;
  }
}

async function loadSchoolHolidays() {
  try {
    const response = await fetch('api/school-holidays');
    if (response.ok) additionalVacations = await response.json();
  } catch {
    // The bundled dates remain available.
  }
}
let editing;
let undoAction;
let noticeTimer;
const editor = $('#editor');
const form = $('#edit-form');

function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function button(label, action, className = '') {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function format(day, options) {
  return new Intl.DateTimeFormat('de-AT', options).format(new Date(day + 'T12:00:00'));
}

function announce(message, undo) {
  clearTimeout(noticeTimer);
  undoAction = undo;
  $('.notice').hidden = false;
  $('#status').textContent = message;
  $('#undo').hidden = !undo;
  noticeTimer = setTimeout(hideNotice, undo ? 12000 : 2800);
}

function hideNotice() {
  clearTimeout(noticeTimer);
  $('.notice').hidden = true;
  undoAction = undefined;
}

$('#undo').addEventListener('click', () => undoAction?.());

async function writeState(next, expectedRevision = revision) {
  const body = JSON.stringify({ revision: expectedRevision, data: next });
  const send = () => fetch('api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(csrfToken && { 'X-Haushalt-CSRF': csrfToken }) },
    body,
  });
  let response = await send();
  if (response.status === 403 && csrfToken) {
    const current = await readState();
    if (current?.profile === $('#profile').value && current.csrfToken && current.csrfToken !== csrfToken) {
      csrfToken = current.csrfToken;
      // The usual revision check still applies to the original draft.
      response = await send();
    }
  }
  if (response.status === 409) return false;
  if (!response.ok) {
    const error = response.status === 413 ? new RangeError('Storage request too large') : new Error('Save failed');
    error.status = response.status;
    error.requestId = response.headers.get('X-Haushalt-Request-ID');
    throw error;
  }
  const current = await response.json();
  ({ revision, data } = current);
  if (current.profile) lastPush = current.lastPush;
  return true;
}

async function save(kind, entries, draft, retry, rebase = mergeIndependentEntries) {
  if (saving || revision === 0) return false;
  saving = true;
  try {
    const approved = draft?.overwrite;
    if (draft) draft.overwrite = null;
    if (approved) {
      const replacement = mergeIndependentEntries(data[kind], entries, approved.data[kind], true);
      if (await writeState({ ...approved.data, [kind]: replacement }, approved.revision)) return true;
    } else if (await writeState({ ...data, [kind]: entries })) return true;
    const latest = await readState();
    const merged = latest && rebase(data[kind], entries, latest.data[kind]);
    const listsStillExist = kind !== 'tasks' || merged?.every(task => latest.data.taskLists.some(list => list.id === task.listId));
    if (merged && listsStillExist && await writeState({ ...latest.data, [kind]: merged }, latest.revision)) return true;
    if (draft && latest && editor.open && editing === draft) {
      draft.conflict = { latest, retry };
      $('#conflict-overwrite').textContent = retry === removeEntry ? 'Trotzdem löschen' : 'Meine Änderungen speichern';
      const newOccurrence = retry !== removeEntry && (singleOccurrence(draft) || followingOccurrences(draft)) && entries.find(entry => !data[kind].some(old => old.id === entry.id));
      showConflict(draft.item, newOccurrence || entries.find(entry => entry.id === draft.item?.id),
        latest.data[kind].find(entry => entry.id === draft.item?.id));
      $('#conflict-actions').hidden = false;
      $('#conflict-reload').focus();
    }
    announce('Eintrag wurde gleichzeitig geändert. Deine Eingaben sind noch da.');
    return false;
  } catch (error) {
    const reference = error.requestId ? ' Fehler-ID: ' + error.requestId : '';
    console.warn('Haushalt save failed', { section: kind, status: error.status, requestId: error.requestId });
    const message = error instanceof RangeError ? 'Der gemeinsame Datenbestand ist zu groß zum Speichern.'
      : error.status === 403 ? 'Speichern abgelehnt. Öffne Haushalt erneut und versuche es noch einmal.'
      : 'Speichern fehlgeschlagen. Bitte versuche es erneut.';
    announce(message + reference);
    return false;
  } finally {
    saving = false;
  }
}

async function readState() {
  const response = await fetch('api/state');
  if (!response.ok) throw new Error('Load failed');
  return response.json();
}

async function initialize() {
  const current = await readState();
  if (current) {
    ({ revision, data } = current);
    if (current.profile) {
      csrfToken = current.csrfToken;
      lastPush = current.lastPush;
      pushStatus = current.pushStatus ?? (current.pushEnabled ? 'ready' : 'missing');
      Object.assign(people, current.profileLabels);
      const profile = $('#profile');
      profile.value = current.profile;
      profile.hidden = true;
      profile.parentElement.append(element('span', 'badge ' + current.profile, people[current.profile]));
      profile.parentElement.querySelector('.sr-only').textContent = 'Home Assistant Profil';
      const person = form.elements.person;
      for (const option of person.options) option.textContent = people[option.value];
    }
    return;
  }
  let initial = seed;
  try {
    initial = JSON.parse(localStorage.getItem(storageKey)) ?? seed;
  } catch {
    announce('Frühere Browserdaten konnten nicht gelesen werden. Beispieldaten werden verwendet.');
  }
  if (!await writeState(normalizeHousehold(initial))) ({ revision, data } = await readState());
}

async function downloadAttachment(file, error = $('#edit-error')) {
  try {
    const response = await fetch('api/attachments/' + file.id);
    if (!response.ok) throw new Error('Download failed');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch {
    error.textContent = 'Der Anhang konnte nicht heruntergeladen werden.';
  }
}

function showAttachments() {
  const list = $('#attachment-list');
  list.replaceChildren();
  const files = [...editing.attachments, ...editing.pendingFiles];
  files.forEach((file, index) => {
    const row = element('li', 'attachment-row');
    const saved = index < editing.attachments.length;
    const label = saved ? button(file.name, () => downloadAttachment(file)) : element('span', '', file.name);
    row.append(label, button('Entfernen', () => {
      if (saved) editing.attachments.splice(index, 1);
      else editing.pendingFiles.splice(index - editing.attachments.length, 1);
      showAttachments();
      form.elements.files.focus();
    }));
    row.lastElementChild.setAttribute('aria-label', file.name + ' entfernen');
    list.append(row);
  });
}

form.elements.files.addEventListener('change', () => {
  const input = form.elements.files;
  const files = [...input.files];
  input.value = '';
  if (!files.length) return;
  if (editing.attachments.length + editing.pendingFiles.length + files.length > maxAttachments
    || files.some(file => !file.size || file.size > maxAttachmentBytes)) {
    $('#edit-error').textContent = 'Wähle insgesamt bis zu zwei Dateien mit jeweils mehr als 0 Byte und höchstens 20 MB.';
    return;
  }
  editing.pendingFiles.push(...files);
  $('#edit-error').textContent = '';
  showAttachments();
});

async function uploadAttachment(file) {
  const response = await fetch('api/attachments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...(csrfToken && { 'X-Haushalt-CSRF': csrfToken }) },
    body: file,
  });
  if (!response.ok) throw new Error('Upload failed');
  const { id } = await response.json();
  return { name: file.name, id };
}

function openEditor(kind, item, occurrenceDay, birthday = Boolean(item?.birthday), contributionPerson = item?.contribution ? item.person : undefined) {
  if (birthday) occurrenceDay = undefined;
  editing = { kind, item, occurrenceDay, birthday, contributionPerson, attachments: [...(item?.attachments ?? [])], pendingFiles: [], uploading: false };
  form.reset();
  $('#conflict-actions').hidden = true;
  $('#conflict-comparison').hidden = true;
  $('#edit-error').textContent = '';
  const isEvent = kind === 'calendar';
  const isTask = kind === 'tasks';
  const batch = !item && Object.hasOwn(batchLabels, kind);
  $('#title-field').hidden = batch || Boolean(contributionPerson);
  form.elements.title.disabled = $('#title-field').hidden;
  $('#batch-titles-field').hidden = !batch;
  form.elements.batchTitles.disabled = !batch;
  form.elements.batchTitles.required = batch;
  $('#batch-titles-label').textContent = batch ? batchLabels[kind] + ' (ein Eintrag pro Zeile)' : '';
  const isDish = kind === 'dishes';
  const isList = kind === 'taskLists';
  const isCost = kind === 'costs';
  const nouns = { calendar: birthday ? 'Geburtstag' : 'Termin', tasks: 'Aufgabe', dishes: 'Gericht', shopping: 'Artikel', taskLists: 'Liste', costs: 'Fixkostenposten' };
  $('#editor-heading').textContent = contributionPerson ? 'Monatliche Einzahlung · ' + people[contributionPerson]
    : nouns[kind] + (item ? ' bearbeiten' : ' hinzufügen');
  $('#time-field').hidden = !isEvent || birthday;
  $('#end-time-field').hidden = !isEvent || birthday;
  $('#repeat-options').hidden = !isEvent && !isTask;
  $('#reminder-options').hidden = !isEvent && !isTask;
  $('#reminder-field').hidden = !isEvent;
  $('#repeat-options').open = Boolean(item?.repeat);
  $('#reminder-options').open = Boolean(item?.reminders?.[$('#profile').value]);
  $('#list-field').hidden = !isTask;
  $('#list-type-field').hidden = !isList;
  $('#list-type-help').hidden = !isList;
  form.elements.listType.value = item?.type ?? 'tasks';
  $('#amount-field').hidden = !isCost;
  $('#cost-category-field').hidden = !isCost || Boolean(contributionPerson);
  form.elements.costCategory.value = item?.costCategory ?? '';
  if (isCost) {
    const categories = new Set(['Versicherungen', 'Sparen', 'Wohnen', 'Energie', 'Mobilität', 'Abos',
      ...data.costs.map(cost => cost.costCategory).filter(Boolean)]);
    $('#cost-categories').replaceChildren(...Array.from(categories, value => new Option(value)));
  }
  $('#frequency-field').hidden = !isCost || Boolean(contributionPerson);
  form.elements.amount.required = isCost;
  form.elements.amount.value = isCost && item ? (item.amountCents / 100).toFixed(2).replace('.', ',') : '';
  form.elements.frequency.value = item?.frequency ?? 'monthly';
  $('#notes-field').hidden = birthday || (!isDish && !isEvent && !isTask);
  $('#notes-label').textContent = isDish ? 'Rezepttext' : 'Notizen';
  $('#attachments-field').hidden = birthday || (!isEvent && !isTask && !isDish);
  form.elements.files.disabled = $('#attachments-field').hidden;
  showAttachments();
  form.elements.notes.value = item?.notes ?? '';
  form.elements.listId.replaceChildren(...data.taskLists.map(list => new Option(list.title, list.id)));
  form.elements.listId.value = item?.listId ?? selectedList ?? data.taskLists[0].id;
  $('#date-field').hidden = birthday || (!isEvent && !isTask);
  $('#person-field').hidden = birthday || Boolean(contributionPerson) || (!isEvent && !isTask && !isCost);
  $('#person-label').textContent = isCost ? 'Zahlung über' : 'Person';
  form.elements.person.querySelector('[value="shared"]').textContent = isCost ? costLabel('shared') : people.shared;
  $('#task-reminder-field').hidden = !isTask;
  $('#date-label').textContent = isTask ? 'Fällig am' : 'Datum';
  form.elements.date.required = isEvent && !birthday;
  $('#birth-day-field').hidden = $('#birth-month-field').hidden = $('#birth-year-field').hidden = !birthday;
  const [, month, day] = (item?.date || selected).split('-');
  for (const [field, value] of Object.entries({ birthDay: day, birthMonth: month, birthYear: item?.birthYear ?? '' })) {
    const input = form.elements[field];
    input.disabled = !birthday;
    input.required = birthday && field !== 'birthYear';
    input.value = birthday ? value : '';
  }
  form.elements.birthYear.max = today.slice(0, 4);
  for (const field of ['title', 'date', 'time', 'endTime', 'repeat', 'until', 'person']) {
    form.elements[field].value = item?.[field] ?? (field === 'date' && isEvent ? selected : field === 'person' ? 'shared' : '');
  }
  if (isCost && !item && costFilter !== 'total') form.elements.person.value = costFilter;
  form.elements[isTask ? 'taskReminder' : 'reminder'].value = item?.reminders?.[$('#profile').value] ?? '';
  $('#until-field').hidden = !isEvent || !form.elements.repeat.value;
  $('#remove').hidden = !item || isList;
  $('#series-scope-field').hidden = !item?.repeat || !occurrenceDay;
  form.elements.seriesScope.value = occurrenceDay ? 'single' : 'series';
  updateSeriesScope();
  editor.showModal();
  const focus = item && (isEvent || isTask) ? $('#editor-heading')
    : contributionPerson ? form.elements.amount : batch ? form.elements.batchTitles : form.elements.title;
  focus.focus({ preventScroll: true });
}

function showConflict(original, pending, latest) {
  const panel = $('#conflict-comparison');
  panel.replaceChildren(element('h3', '', 'Versionen vergleichen'));
  panel.hidden = false;
  if (!latest || !pending) {
    panel.append(element('p', '', !latest ? 'Der gespeicherte Eintrag wurde inzwischen gelöscht.' : 'Deine Aktion würde den inzwischen geänderten Eintrag löschen.'));
    return;
  }
  const names = { title: 'Titel', date: 'Datum', birthYear: 'Geburtsjahr', time: 'Von', endTime: 'Bis', person: 'Person', notes: 'Notizen',
    repeat: 'Wiederholung', until: 'Serienende', reminders: 'Erinnerung', attachments: 'Anhänge',
    listId: 'Aufgabenliste', amountCents: 'Betrag', frequency: 'Zahlungsrhythmus', costCategory: 'Kategorie', excludedDates: 'Ausnahmen' };
  const display = (field, entry) => {
    const value = entry[field];
    if (field === 'attachments') return value?.map(file => file.name).join(', ') || '–';
    if (field === 'reminders') return value?.[$('#profile').value] || '–';
    if (field === 'excludedDates') return value?.join(', ') || '–';
    if (field === 'person') return (editing.kind === 'costs' ? costLabel(value) : people[value]) ?? '–';
    if (field === 'listId') return data.taskLists.find(list => list.id === value)?.title ?? '–';
    if (field === 'amountCents') return value === undefined ? '–' : euros(value);
    return value || '–';
  };
  const fields = changedEditorFields(original, pending, latest, Object.keys(names));
  if (!fields.length) panel.append(element('p', '', 'Der Eintrag wurde in einer anderen Sitzung geändert.'));
  for (const field of fields) {
    const row = element('div', 'conflict-field');
    row.append(element('strong', '', names[field]), element('span', '', 'Meine Eingabe: ' + display(field, pending)),
      element('span', '', 'Aktuell gespeichert: ' + display(field, latest)));
    panel.append(row);
  }
}

function followingOccurrences(draft) {
  return draft.item?.repeat && draft.occurrenceDay && form.elements.seriesScope.value === 'following';
}

function singleOccurrence(draft) {
  return draft.item?.repeat && draft.occurrenceDay && form.elements.seriesScope.value === 'single';
}

function updateSeriesScope() {
  const { kind, item, occurrenceDay, birthday } = editing;
  const single = singleOccurrence(editing);
  const following = followingOccurrences(editing);
  if (item?.repeat) form.elements.date.value = single || following ? occurrenceDay : item.date;
  $('#repeat-options').hidden = (kind !== 'calendar' && kind !== 'tasks') || birthday || Boolean(single);
  $('#remove').textContent = birthday ? 'Geburtstag löschen' : item?.repeat ? (single ? 'Nur diesen Termin löschen' : following ? 'Diesen und folgende löschen' : 'Serie löschen') : 'Löschen';
}

form.elements.seriesScope.addEventListener('change', updateSeriesScope);
$('#conflict-reload').addEventListener('click', () => {
  const { kind, item, occurrenceDay, conflict } = editing;
  if (!conflict) return;
  ({ revision, data } = conflict.latest);
  editor.close();
  render();
  const current = item && data[kind].find(entry => entry.id === item.id);
  if (current) openEditor(kind, current, occurrenceDay && occursOn(current, occurrenceDay) ? occurrenceDay : undefined);
  else announce(item ? 'Der Eintrag wurde inzwischen gelöscht.' : 'Aktuelle Daten geladen.');
});
$('#conflict-overwrite').addEventListener('click', () => {
  const { conflict } = editing;
  if (!conflict) return;
  editing.overwrite = conflict.latest;
  $('#conflict-actions').hidden = true;
  $('#conflict-comparison').hidden = true;
  conflict.retry();
});

form.elements.repeat.addEventListener('change', () => { $('#until-field').hidden = editing.kind !== 'calendar' || !form.elements.repeat.value; });
editor.addEventListener('cancel', event => { if (editing?.uploading) event.preventDefault(); });
$('#cancel').addEventListener('click', () => editor.close());
function onEditorBackdrop(event) {
  if (event.target !== editor) return false;
  const { top, right, bottom, left } = editor.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

let editorBackdropPressed = false;
editor.addEventListener('pointerdown', event => { editorBackdropPressed = onEditorBackdrop(event); });
editor.addEventListener('pointercancel', () => { editorBackdropPressed = false; });
editor.addEventListener('click', event => {
  const dismiss = editorBackdropPressed && onEditorBackdrop(event);
  editorBackdropPressed = false;
  if (dismiss && editing?.kind === 'calendar' && !editing.uploading && !saving) editor.close();
});
async function removeEntry() {
  const draft = editing;
  const { kind, item, occurrenceDay } = draft;
  const previous = data[kind];
  const next = singleOccurrence(draft) ? changeSeriesOccurrence(previous, item.id, occurrenceDay)
    : followingOccurrences(draft) ? changeSeriesFrom(previous, item.id, occurrenceDay)
    : previous.filter(entry => entry.id !== item.id && (kind !== 'calendar' || entry.seriesId !== item.id));
  if (!next || !await save(kind, next, draft, removeEntry)) {
    $('#edit-error').textContent = $('#status').textContent || 'Der Termin konnte nicht gelöscht werden.';
    return;
  }
  editor.close();
  render();
  ($('#calendar-day-heading') ?? $('#heading')).focus({ preventScroll: true });
  announce('Eintrag gelöscht.', async () => {
    const restored = mergeIndependentEntries(next, previous, data[kind]);
    if (restored && await save(kind, restored)) { render(); announce('Eintrag wiederhergestellt.'); }
  });
}
$('#remove').addEventListener('click', removeEntry);

form.addEventListener('submit', async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  const draft = editing;
  if (draft.uploading || saving) return;
  const { kind, item, occurrenceDay } = draft;
  const single = singleOccurrence(draft);
  const following = followingOccurrences(draft);
  const batch = !item && Object.hasOwn(batchLabels, kind);
  const titles = batch ? batchTitles(values.batchTitles) : [draft.contributionPerson ? 'Einzahlung Haushaltskonto' : values.title.trim()];
  if (batch && (!titles.length || titles.some(title => title.length > 160))) {
    $('#edit-error').textContent = 'Gib mindestens einen Eintrag ein. Jede Zeile darf bis zu 160 Zeichen haben.';
    form.elements.batchTitles.focus();
    return;
  }
  const [title] = titles;
  if (!title || (kind === 'calendar' && !single && values.repeat && values.until && values.until < values.date)) {
    $('#edit-error').textContent = title ? 'Das Serienende muss am Startdatum oder danach liegen.' : 'Bitte gib einen Titel ein.';
    return;
  }
  let entry = { ...item, id: item?.id ?? newId(), title };
  if (kind === 'taskLists') entry.type = values.listType;
  if (kind === 'calendar') {
    if (!draft.birthday && !validCalendarEndTime(values.time, values.endTime)) {
      $('#edit-error').textContent = values.time ? 'Die Bis-Uhrzeit muss am selben Tag nach der Von-Uhrzeit liegen.' : 'Gib zuerst eine Von-Uhrzeit ein.';
      form.elements[values.time ? 'endTime' : 'time'].focus();
      return;
    }
    Object.assign(entry, { date: values.date, time: values.time, person: values.person, repeat: values.repeat, until: values.repeat ? values.until : '' });
    if (values.endTime && !draft.birthday) entry.endTime = values.endTime;
    else delete entry.endTime;
    if (draft.birthday) {
      const date = birthdayDate(values.birthDay, values.birthMonth, values.birthYear.padStart(values.birthYear ? 4 : 0, '0'));
      if (!date || (values.birthYear && date > today)) {
        $('#edit-error').textContent = 'Gib ein gültiges Geburtsdatum ein. Mit Geburtsjahr darf es nicht in der Zukunft liegen.';
        form.elements.birthDay.focus();
        return;
      }
      Object.assign(entry, { birthday: true, birthYear: values.birthYear ? Number(values.birthYear) : null, date, time: '', repeat: 'yearly', until: '' });
    }
    entry = setReminder(entry, $('#profile').value, values.reminder);
  }
  if (kind === 'tasks') {
    if (values.repeat && !values.date) {
      $('#edit-error').textContent = 'Wähle ein Fälligkeitsdatum für die Wiederholung.';
      form.elements.date.focus();
      return;
    }
    Object.assign(entry, { date: values.date, person: values.person, listId: values.listId, repeat: values.repeat });
    entry = setReminder(entry, $('#profile').value, values.taskReminder);
  }
  if (kind === 'costs') {
    const amountCents = euroCents(values.amount);
    if (amountCents === null) {
      $('#edit-error').textContent = 'Gib einen Betrag größer als null mit höchstens zwei Nachkommastellen ein.';
      form.elements.amount.focus();
      return;
    }
    Object.assign(entry, { amountCents, frequency: values.frequency, person: values.person });
    if (!draft.contributionPerson) entry.costCategory = values.costCategory.trim();
    if (draft.contributionPerson) Object.assign(entry, { contribution: true, frequency: 'monthly', person: draft.contributionPerson });
  }
  if (!draft.birthday && (kind === 'dishes' || kind === 'calendar' || kind === 'tasks')) entry.notes = values.notes.trim();
  if (!draft.birthday && (kind === 'calendar' || kind === 'tasks' || kind === 'dishes')) {
    const files = [...draft.pendingFiles];
    const submit = form.querySelector('button[type=submit]');
    const cancel = $('#cancel');
    const remove = $('#remove');
    const input = form.elements.files;
    draft.uploading = true;
    submit.disabled = true;
    cancel.disabled = true;
    remove.disabled = true;
    input.disabled = true;
    $('#attachment-list').inert = true;
    if (files.length) $('#edit-progress').textContent = 'Anhänge werden hochgeladen …';
    try {
      if (!validAttachments(files.map(file => ({ name: file.name, id: '0'.repeat(64) })))) throw new Error('Invalid filename');
      for (const file of files) {
        draft.attachments.push(await uploadAttachment(file));
        draft.pendingFiles.shift();
      }
      entry.attachments = [...draft.attachments];
    } catch {
      $('#edit-error').textContent = 'Ein Anhang konnte nicht hochgeladen werden. Prüfe Dateiname und Verbindung.';
      return;
    } finally {
      draft.uploading = false;
      submit.disabled = false;
      cancel.disabled = false;
      remove.disabled = false;
      input.disabled = false;
      $('#attachment-list').inert = false;
      $('#edit-progress').textContent = '';
      showAttachments();
      if (files.length) submit.focus();
    }
    if (editing !== draft || !editor.open) return;
  }
  const added = batch ? titles.map(taskTitle => ({ ...entry, id: newId(), title: taskTitle })) : [entry];
  const entries = single ? changeSeriesOccurrence(data.calendar, item.id, occurrenceDay, { ...entry, id: newId() })
    : following ? changeSeriesFrom(data.calendar, item.id, occurrenceDay, { ...entry, id: newId() })
    : item ? data[kind].map(old => old.id === item.id ? entry : old) : [...data[kind], ...added];
  if (!entries || !await save(kind, entries, draft, () => form.requestSubmit())) {
    $('#edit-error').textContent = $('#status').textContent || 'Speichern ist gerade nicht möglich. Deine Eingaben sind noch da.';
    return;
  }
  if (kind === 'calendar' && !draft.birthday && (!item || single || following)) {
    if (selected.slice(0, 7) !== entry.date.slice(0, 7)) calendarMonth = entry.date;
    selected = entry.date;
  }
  if (kind === 'taskLists') selectedList = entry.id;
  if (batch && kind === 'tasks') selectedList = entry.listId;
  editor.close();
  render();
  ($('#calendar-day-heading') ?? $('#heading')).focus({ preventScroll: true });
  announce(batch && added.length > 1 ? added.length + ' ' + batchLabels[kind] + ' hinzugefügt.' : 'Gespeichert.');
});

function card(title) {
  const section = element('section', 'card');
  section.append(element('h2', '', title));
  return section;
}

function itemRow(kind, item, day) {
  const row = element('div', 'row');
  const taskContent = kind === 'tasks' ? element('div', 'task-content') : null;
  const taskMeta = taskContent && element('div', 'task-meta');
  if (taskContent) row.classList.add('task-row');
  if (kind === 'tasks' || kind === 'shopping') {
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.checked = Boolean(item.done);
    checkbox.setAttribute('aria-label', item.title + (item.done ? ' wieder öffnen' : ' abhaken'));
    checkbox.addEventListener('change', async () => {
      const update = done => save(kind, data[kind].map(entry => entry.id === item.id ? { ...entry, done } : entry));
      const following = [...$('#view').querySelectorAll('input[type=checkbox]')];
      const nextId = following[following.indexOf(checkbox) + 1]?.dataset.itemId;
      checkbox.disabled = true;
      if (!await update(checkbox.checked)) { checkbox.checked = Boolean(item.done); checkbox.disabled = false; return; }
      render();
      const remaining = [...$('#view').querySelectorAll('input[type=checkbox]')];
      (remaining.find(input => input.dataset.itemId === (item.done ? item.id : nextId)) ?? $('#view summary') ?? remaining.at(-1) ?? $('.quick input') ?? $('#heading')).focus();
      const next = kind === 'tasks' && !item.done && item.repeat && data.tasks.find(task => task.id === item.id && task.date !== item.date && !task.done);
      if (next) {
        announce('Abgehakt. Nächste Fälligkeit am ' + format(next.date, { dateStyle: 'medium' }) + '.');
        return;
      }
      announce(item.done ? 'Wieder offen.' : 'Abgehakt.', async () => {
        if (await update(Boolean(item.done))) { render(); announce('Änderung rückgängig gemacht.'); }
      });
    });
    checkbox.dataset.itemId = item.id;
    if (kind === 'shopping') {
      const toggle = element('label', 'shopping-toggle');
      toggle.append(checkbox, element('span', '', item.title));
      row.append(toggle);
    } else row.append(checkbox);
  }
  if (kind === 'calendar') row.append(element('span', 'time', item.endTime ? item.time + '–' + item.endTime : item.time || 'Ganztags'));
  if (item.category) {
    row.append(element('span', 'public-title', item.title), element('span', 'badge ' + item.category, publicLabels[item.category]));
    return row;
  }
  const detail = button(kind === 'shopping' ? 'Bearbeiten' : item.title, () => openEditor(kind, item, day), 'item-title');
  detail.setAttribute('aria-label', item.title + ' bearbeiten');
  (taskContent ?? row).append(detail);
  if (item.birthday) {
    const age = birthdayAge(item, day);
    row.append(element('span', 'badge birthday', age === null ? 'Geburtstag' : 'Geburtstag · ' + age + (age === 1 ? ' Jahr' : ' Jahre')));
  }
  if (kind === 'tasks' && view === 'today') {
    taskMeta.append(element('span', 'time', data.taskLists.find(list => list.id === item.listId)?.title));
  }
  if (item.person && !item.birthday) (taskContent ?? row).append(element('span', 'badge ' + item.person, people[item.person]));
  if (kind === 'tasks' && item.date) taskMeta.append(element('span', 'time', format(item.date, { day: 'numeric', month: 'short' })));
  if (kind === 'tasks' && item.repeat) {
    const cadence = { daily: 'Täglich', weekly: 'Wöchentlich', monthly: 'Monatlich', yearly: 'Jährlich' };
    taskMeta.append(element('span', 'time', cadence[item.repeat]));
  }
  if (item.reminders?.[$('#profile').value]) (taskMeta ?? row).append(element('span', 'time', 'Erinnerung'));
  if (!item.birthday && (kind === 'calendar' || kind === 'tasks')) {
    const count = item.attachments?.length ?? 0;
    const extras = [item.notes && 'Notiz', count === 1 ? '1 Anhang' : count > 1 ? count + ' Anhänge' : ''].filter(Boolean);
    if (extras.length) (taskMeta ?? row).append(element('span', 'time entry-extras', extras.join(' · ')));
  }
  if (taskContent) {
    if (taskMeta.childElementCount) taskContent.append(taskMeta);
    row.append(taskContent);
  }
  return row;
}

const householdEventsOn = day => calendarEntriesOn(data.calendar, day, showBirthdays);
const visiblePublicDatesOn = day => publicDatesOn(day, additionalVacations).filter(entry => showSchoolVacations || entry.category !== 'vacation');
const eventsOn = day => [...visiblePublicDatesOn(day).filter(entry => showHolidays || entry.category !== 'holiday'), ...householdEventsOn(day),
  ...calendarTasksOn(data.tasks, day, showCalendarTasks).map(task => ({ title: task.title, task, category: 'due-task' }))];

function list(section, kind, entries, empty, day) {
  if (!entries.length) section.append(element('p', 'empty', empty));
  for (const entry of entries) section.append(entry.task ? itemRow('tasks', entry.task) : itemRow(kind, entry, day));
}

function calendarView() {
  const wrapper = element('div', 'stack');
  const compact = compactCalendar.matches;
  const base = monthView ? calendarMonth.slice(0, 8) + '01' : selected;
  const weekday = (new Date(base + 'T12:00:00').getDay() + 6) % 7;
  const firstDay = shiftDay(base, -weekday);
  const lastDay = shiftDay(firstDay, 6);
  const shortDate = day => format(day, { day: 'numeric', month: 'short' });
  const title = monthView ? format(calendarMonth, { month: 'long', year: 'numeric' }) : shortDate(firstDay) + ' – ' + shortDate(lastDay);
  const panel = card(title);
  panel.classList.add('calendar-card');
  const toolbar = element('div', 'toolbar');
  const navigate = direction => {
    if (monthView) {
      const date = new Date(calendarMonth + 'T12:00:00');
      date.setDate(1);
      date.setMonth(date.getMonth() + direction);
      selected = calendarMonth = dateKey(date);
    } else selected = shiftDay(selected, 7 * direction);
    render();
  };
  toolbar.classList.add('calendar-toolbar');
  const navigation = element('div', 'toolbar calendar-navigation');
  navigation.setAttribute('role', 'group');
  navigation.setAttribute('aria-label', 'Zeitraum wechseln');
  const controls = [
    ['previous', 'Zurück', '←', () => navigate(-1)],
    ['today', 'Heute', '', () => { selected = calendarMonth = today; render(); }],
    ['next', 'Weiter', '→', () => navigate(1)],
  ];
  for (const [id, label, icon, action] of controls) {
    const control = button('', () => { action(); $('#calendar-' + id).focus(); }, id === 'today' ? 'primary' : '');
    control.id = 'calendar-' + id;
    const caption = element('span', '', label);
    if (icon) {
      const arrow = element('span', 'calendar-arrow', icon);
      arrow.setAttribute('aria-hidden', 'true');
      if (id === 'previous') control.append(arrow, caption);
      else control.append(caption, arrow);
    } else control.append(caption);
    navigation.append(control);
  }
  const viewSwitch = button(monthView ? 'Woche anzeigen' : 'Monat anzeigen', () => {
    monthView = !monthView;
    calendarMonth = selected;
    render();
    $('#calendar-view-switch').focus();
  }, 'calendar-view-switch');
  viewSwitch.id = 'calendar-view-switch';
  toolbar.append(navigation, viewSwitch);
  const legend = element('div', 'legend');
  const vacationLabel = element('label', 'calendar-toggle');
  const vacationToggle = element('input');
  vacationToggle.type = 'checkbox';
  vacationToggle.id = 'school-vacations';
  vacationToggle.checked = showSchoolVacations;
  vacationToggle.addEventListener('change', () => saveCalendarPreference(vacationToggle, 'vacations'));
  vacationLabel.append(vacationToggle, element('span', 'badge vacation', publicLabels.vacation));
  const birthdayLabel = element('label', 'calendar-toggle');
  const birthdayToggle = element('input');
  birthdayToggle.type = 'checkbox';
  birthdayToggle.id = 'show-birthdays';
  birthdayToggle.checked = showBirthdays;
  birthdayToggle.addEventListener('change', () => saveCalendarPreference(birthdayToggle, 'birthdays'));
  birthdayLabel.append(birthdayToggle, element('span', 'badge birthday', 'Geburtstage'));
  const taskLabel = element('label', 'calendar-toggle');
  const taskToggle = element('input');
  taskToggle.type = 'checkbox';
  taskToggle.id = 'show-calendar-tasks';
  taskToggle.checked = showCalendarTasks;
  taskToggle.addEventListener('change', () => saveCalendarPreference(taskToggle, 'tasks'));
  taskLabel.append(taskToggle, element('span', 'badge due-task', 'Aufgaben'));
  const holidayLabel = element('label', 'calendar-toggle');
  const holidayToggle = element('input');
  holidayToggle.type = 'checkbox';
  holidayToggle.id = 'show-holidays';
  holidayToggle.checked = showHolidays;
  holidayToggle.addEventListener('change', () => saveCalendarPreference(holidayToggle, 'holidays'));
  holidayLabel.append(holidayToggle, element('span', 'badge holiday', 'Feiertage'));
  legend.append(holidayLabel, vacationLabel, birthdayLabel, taskLabel);
  panel.append(toolbar);
  const grid = element('div', 'calendar-grid ' + (monthView ? 'month' : 'week'));
  if (monthView) {
    let swipeStart;
    grid.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' && event.isPrimary) {
        swipeStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
      } else if (event.pointerType === 'touch') swipeStart = undefined;
    });
    grid.addEventListener('pointercancel', () => { swipeStart = undefined; });
    grid.addEventListener('pointerup', event => {
      if (event.pointerId !== swipeStart?.id) return;
      const horizontal = event.clientX - swipeStart.x;
      const vertical = event.clientY - swipeStart.y;
      swipeStart = undefined;
      if (Math.abs(horizontal) >= 55 && Math.abs(horizontal) > Math.abs(vertical) * 1.5) {
        navigate(horizontal < 0 ? 1 : -1);
      }
    });
  }
  if (monthView) {
    for (let index = 0; index < 7; index++) {
      const header = element('span', 'calendar-weekday', format(shiftDay(firstDay, index), { weekday: 'short' }));
      header.setAttribute('aria-hidden', 'true');
      grid.append(header);
    }
  }
  for (let index = 0; index < (monthView ? 42 : 7); index++) {
    const day = shiftDay(base, index - weekday);
    const entries = eventsOn(day);
    const cell = button('', () => {
      selected = day;
      calendarDayOpen = true;
      render();
      $('#calendar-day-heading')?.focus({ preventScroll: true });
    }, 'day');
    cell.setAttribute('aria-label', format(day, { dateStyle: 'full' }) + ', ' + entries.length + (entries.length === 1 ? ' Eintrag' : ' Einträge'));
    if (monthView && day.slice(0, 7) !== base.slice(0, 7)) cell.classList.add('outside-month');
    cell.dataset.day = day;
    cell.setAttribute('aria-pressed', String(day === selected));
    if (day === today) cell.setAttribute('aria-current', 'date');
    if (entries.length) cell.setAttribute('aria-description', entries.map(entry => (entry.birthday ? 'Geburtstag' : publicLabels[entry.category] ?? people[entry.person]) + ' – ' + entry.title).join(', '));
    cell.append(element('span', 'day-label', format(day, monthView ? { day: 'numeric' } : { weekday: 'short', day: 'numeric' })));
    if (day === today) cell.classList.add('current-day');
    const visibleEntries = monthView && compact ? entries.slice(0, 3) : entries;
    for (const entry of visibleEntries) {
      const chip = element('span', 'event-chip ' + (entry.birthday ? 'birthday' : entry.category ?? entry.person),
        calendarChipLabels[entry.category] ?? entry.title);
      if (!entry.category) chip.title = entry.title;
      cell.append(chip);
    }
    const remaining = entries.length - visibleEntries.length;
    if (remaining) {
      const overflow = element('span', 'calendar-overflow', '+' + remaining);
      overflow.setAttribute('aria-hidden', 'true');
      cell.append(overflow);
    }
    grid.append(cell);
  }
  panel.append(grid, legend);
  wrapper.append(panel);
  const narrow = narrowCalendar.matches;
  if (narrow && !calendarDayOpen) return wrapper;
  const agenda = element(narrow ? 'dialog' : 'section', narrow ? 'calendar-day-sheet' : 'card calendar-day-panel');
  agenda.setAttribute('aria-labelledby', 'calendar-day-heading');
  const header = element('div', 'calendar-day-header');
  const heading = element('h2', 'calendar-day-date', '');
  const dayNumber = element('span', 'calendar-day-number', format(selected, { day: 'numeric' }));
  dayNumber.setAttribute('aria-hidden', 'true');
  const dateText = element('span', 'calendar-day-date-copy');
  dateText.append(element('strong', '', format(selected, { weekday: 'long' })),
    element('span', '', format(selected, { day: 'numeric', month: 'long', year: 'numeric' })));
  if (selected === today) dateText.append(element('span', 'calendar-day-today', 'Heute'));
  heading.append(dayNumber, dateText);
  heading.id = 'calendar-day-heading';
  heading.tabIndex = -1;
  const actions = element('div', 'toolbar');
  const choices = element('details', 'calendar-entry-choices');
  choices.append(element('summary', '', '+ Eintrag'),
    button('Termin', () => openEditor('calendar')),
    button('Geburtstag', () => openEditor('calendar', undefined, undefined, true)));
  actions.append(choices);
  if (narrow) {
    const close = () => {
      calendarDayOpen = false;
      agenda.close();
      render();
      ($('.day[data-day="' + selected + '"]') ?? $('#calendar-view-switch'))?.focus({ preventScroll: true });
    };
    actions.append(button('Schließen', close));
    agenda.addEventListener('cancel', event => { event.preventDefault(); close(); });
    const aboveSheet = event => event.target === agenda && event.clientY < agenda.getBoundingClientRect().top;
    let startedAboveSheet = false;
    agenda.addEventListener('pointerdown', event => { startedAboveSheet = aboveSheet(event); });
    agenda.addEventListener('pointercancel', () => { startedAboveSheet = false; });
    agenda.addEventListener('click', event => {
      if (startedAboveSheet && aboveSheet(event)) close();
      startedAboveSheet = false;
    });
  }
  header.append(heading, actions);
  const body = element('div', 'calendar-day-body');
  list(body, 'calendar', eventsOn(selected), 'Keine Einträge an diesem Tag.', selected);
  agenda.append(header, body);
  wrapper.append(agenda);
  return wrapper;
}

function todayView() {
  const wrapper = element('div', 'today-grid');
  const agenda = card('Termine');
  const days = Array.from({ length: 31 }, (_, index) => shiftDay(today, index));
  const nextDay = days.find(day => calendarEntriesOn(data.calendar, day, false).length);
  if (nextDay && nextDay !== today) {
    agenda.append(element('p', 'empty', 'Heute keine Termine. Als Nächstes: ' + format(nextDay, { dateStyle: 'full' })));
  }
  const entries = [...visiblePublicDatesOn(today), ...(nextDay ? calendarEntriesOn(data.calendar, nextDay, false) : [])];
  list(agenda, 'calendar', entries, 'Keine Termine in den nächsten 31 Tagen.', nextDay);
  agenda.append(button('Termin hinzufügen', () => { selected = today; openEditor('calendar'); }, 'primary'));
  const birthdays = card('Geburtstage');
  const birthdayEntries = data.calendar.filter(entry => entry.birthday);
  const birthdayDays = days.slice(0, 1 + 5).map(day => ({ day, entries: calendarEntriesOn(birthdayEntries, day, true) }))
    .filter(group => group.entries.length);
  if (!birthdayDays.length) birthdays.append(element('p', 'empty', 'Keine Geburtstage heute oder in den nächsten 5 Tagen.'));
  for (const { day, entries } of birthdayDays) {
    const group = element('section', 'agenda-day');
    group.append(element('h3', '', day === today ? 'Heute' : format(day, { weekday: 'long', day: 'numeric', month: 'long' })));
    list(group, 'calendar', entries, '', day);
    birthdays.append(group);
  }
  const tasks = card('Fällige Aufgaben');
  list(tasks, 'tasks', data.tasks.filter(item => !item.done && item.date && item.date <= today), 'Keine Aufgaben fällig.');
  tasks.append(button('Aufgabe hinzufügen', () => openEditor('tasks')));
  const shopping = card('Einkauf');
  const count = data.shopping.filter(item => !item.done).length;
  shopping.append(element('p', 'empty', count + (count === 1 ? ' offener Artikel' : ' offene Artikel')),
    button('Einkaufsliste öffnen', () => changeView('shopping')));
  wrapper.append(agenda, birthdays, tasks, shopping);
  if (pushStatus) {
    const notifications = card('Handy-Push');
    const status = element('p', 'time');
    status.setAttribute('role', 'status');
    const summary = element('p', 'time');
    function showLastPush() {
      if (!lastPush) { summary.textContent = 'Noch kein Versandversuch.'; return; }
      const when = new Intl.DateTimeFormat('de-AT', { dateStyle: 'short', timeStyle: 'short' }).format(lastPush.time);
      summary.textContent = (lastPush.kind === 'test' ? 'Letzter Test' : 'Letzte Erinnerung') + ' · ' + when + ' · '
        + (lastPush.accepted ? 'Von Home Assistant angenommen' : 'Annahme fehlgeschlagen');
    }
    showLastPush();
    const test = button('Test-Push an mein iPhone', async () => {
      test.disabled = true;
      status.textContent = 'Testnachricht wird gesendet …';
      try {
        const response = await fetch('api/push-test', { method: 'POST', headers: { 'X-Haushalt-CSRF': csrfToken } });
        if (response.ok || response.status === 502) {
          ({ lastPush } = await response.json());
          showLastPush();
        }
        status.textContent = response.ok ? 'Home Assistant hat den Test angenommen. Prüfe dein iPhone.'
          : response.status === 429 ? 'Bitte warte kurz, bevor du erneut testest.'
          : 'Home Assistant hat den Test nicht bestätigt.';
      } catch {
        status.textContent = 'Der Test konnte nicht gesendet werden.';
      } finally {
        test.disabled = false;
      }
    });
    if (pushStatus !== 'ready') {
      const messages = {
        missing: 'Für dein Profil ist noch keine Webhook-URL hinterlegt.',
        invalid: 'Die Webhook-URL deines Profils ist ungültig. Verwende die vollständige interne URL.',
        duplicate: 'Beide Profile verwenden dieselbe Webhook-ID. Hinterlege je Profil eine eigene ID.',
      };
      test.disabled = true;
      status.textContent = messages[pushStatus] + ' Prüfe die App-Konfiguration und starte Haushalt danach neu.';
    }
    notifications.append(summary, test, status);
    wrapper.append(notifications);
  }
  return wrapper;
}

async function duplicateChecklist(source) {
  if (saving) return;
  saving = true;
  const suffix = ' (Kopie)';
  const copy = { ...source, id: newId(), title: source.title.slice(0, 160 - suffix.length) + suffix };
  const buildCopy = state => ({
    ...state,
    taskLists: [...state.taskLists, copy],
    tasks: [...state.tasks, ...copyChecklistTasks(state.tasks, source.id, copy.id, newId)],
  });
  try {
    let saved = await writeState(buildCopy(data));
    if (!saved) {
      const latest = await readState();
      if (latest?.data.taskLists.some(list => list.id === source.id && list.type === 'checklist')) {
        saved = await writeState(buildCopy(latest.data), latest.revision);
      }
    }
    if (!saved) throw new Error('Checklist copy conflicted');
    selectedList = copy.id;
    taskFilter = false;
    render();
    $('.task-lists [aria-pressed=true]')?.focus();
    announce('Checkliste kopiert. Alle Punkte sind offen.');
  } catch {
    announce('Die Checkliste konnte nicht kopiert werden. Bitte versuche es erneut.');
  } finally {
    saving = false;
  }
}

function listView(kind) {
  const shopping = kind === 'shopping';
  const activeList = data.taskLists.find(list => list.id === selectedList) ?? data.taskLists[0];
  const entries = data[kind].filter(item => shopping || (item.listId === activeList.id && (!taskFilter || item.person === $('#profile').value)));
  const open = entries.filter(item => !item.done);
  const panel = card(shopping ? 'Einkaufsliste' : activeList.title);
  let taskSearch;
  let noMatches;
  if (shopping) {
    const quick = element('form', 'quick');
    const label = element('label', '', 'Neuer Artikel');
    const input = element('input');
    input.maxLength = 160;
    input.required = true;
    label.append(input);
    quick.append(label, element('button', 'primary', 'Hinzufügen'));
    quick.addEventListener('submit', async event => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) { announce('Bitte gib einen Artikelnamen ein.'); return; }
      if (await save(kind, [...data[kind], { id: newId(), title }])) {
        render();
        $('.quick input').focus();
        announce('Artikel hinzugefügt.');
      }
    });
    panel.append(quick, button('Mehrere Artikel hinzufügen', () => openEditor('shopping')));
  } else {
    const toolbar = element('div', 'toolbar');
    const listGroups = element('div', 'task-list-groups');
    for (const [type, title, empty] of [
      ['tasks', 'Aufgabenlisten', 'Noch keine Aufgabenlisten.'],
      ['checklist', 'Checklisten', 'Noch keine Checklisten.'],
    ]) {
      const group = element('section', 'task-list-group');
      const heading = element('h3', '', title);
      heading.id = 'task-list-heading-' + type;
      group.setAttribute('aria-labelledby', heading.id);
      const picker = element('div', 'toolbar task-lists');
      for (const list of data.taskLists.filter(list => (list.type ?? 'tasks') === type)) {
        const count = data.tasks.filter(task => task.listId === list.id && !task.done).length;
        const option = button(list.title + ' (' + count + ')', () => {
          selectedList = list.id;
          taskQuery = '';
          render();
          $('.task-lists [aria-pressed=true]')?.focus();
        }, 'task-list-option');
        option.setAttribute('aria-label', list.title + ', ' + count + ' offen');
        option.setAttribute('aria-pressed', String(list.id === activeList.id));
        picker.append(option);
      }
      group.append(heading, picker.childElementCount ? picker : element('p', 'empty', empty));
      listGroups.append(group);
    }
    toolbar.append(button('Neue Liste', () => openEditor('taskLists')), button('Liste bearbeiten', () => openEditor('taskLists', activeList)));
    if (activeList.type === 'checklist') {
      toolbar.append(button('Checkliste kopieren', () => duplicateChecklist(activeList)));
      if (data.tasks.some(task => task.listId === activeList.id && task.done)) {
        toolbar.append(button('Alle Punkte wieder öffnen', async () => {
          const reopened = data.tasks.map(task => task.listId === activeList.id && task.done ? { ...task, done: false } : task);
          if (!await save('tasks', reopened)) return;
          render();
          $('.task-lists [aria-pressed=true]')?.focus();
          announce('Alle Punkte sind wieder offen.');
        }));
      }
    }
    panel.append(listGroups, toolbar);
    const taskActions = element('div', 'toolbar');
    const filter = button('Meine Aufgaben', () => { taskFilter = !taskFilter; render(); $('.task-filter').focus(); }, 'task-filter');
    filter.setAttribute('aria-pressed', String(taskFilter));
    taskActions.append(button('Aufgabe hinzufügen', () => openEditor(kind), 'primary'), filter);
    panel.append(taskActions);
    if (entries.length) {
      const label = element('label', 'list-search', 'In dieser Liste suchen');
      taskSearch = element('input');
      taskSearch.type = 'search';
      taskSearch.value = taskQuery;
      label.append(taskSearch);
      noMatches = element('p', 'empty', 'Keine passenden Einträge.');
      noMatches.setAttribute('role', 'status');
      panel.append(label, noMatches);
    }
  }
  const listId = shopping ? undefined : activeList.id;
  const isOpenInList = item => !item.done && (shopping || item.listId === listId);
  const firstOpenTask = data[kind].find(isOpenInList);
  if (!open.length || (open.length === 1 && open[0].id === firstOpenTask?.id)) {
    list(panel, kind, open, shopping ? 'Die Einkaufsliste ist leer.' : 'Keine offenen Aufgaben.');
  } else {
    open.forEach((item, index) => {
      const row = itemRow(kind, item);
      row.dataset.sortIndex = index;
      const handle = element('button', 'task-grip', '⋮⋮');
      handle.type = 'button';
      handle.setAttribute('aria-label', item.title + ' verschieben. Pfeil nach oben oder unten drücken oder ziehen.');
      const saveOrder = async reorder => {
        const next = reorder(data[kind]);
        if (!next || !await save(kind, next, undefined, undefined, (_previous, _desired, latest) => reorder(latest))) return;
        if (view === kind) {
          render();
          const moved = [...document.querySelectorAll('[data-task-reorder]')].find(node => node.dataset.taskReorder === item.id);
          (moved ?? $(shopping ? '.quick input' : '.task-filter'))?.focus();
        }
        announce('Reihenfolge gespeichert.');
      };
      const moveTo = targetIndex => {
        if (targetIndex === index || !open[targetIndex]) return;
        const ids = open.map(task => task.id);
        return saveOrder(items => moveOpenTask(items, listId, item.id, ids[targetIndex], Math.sign(targetIndex - index), ids));
      };
      handle.dataset.taskReorder = item.id;
      const controls = element('div', 'task-reorder-controls');
      if (item.id !== firstOpenTask?.id) {
        const top = button('⤒', () => saveOrder(items => {
          const ids = items.filter(isOpenInList).map(entry => entry.id);
          return ids[0] === item.id ? items : moveOpenTask(items, listId, item.id, ids[0], -1, ids);
        }), 'task-move-top');
        top.title = 'Ganz nach oben';
        top.setAttribute('aria-label', item.title + ' ganz nach oben verschieben');
        controls.append(top);
      }
      const actions = element('div', 'toolbar task-move-actions');
      actions.hidden = true;
      handle.setAttribute('aria-expanded', 'false');
      for (const [label, offset] of [['Nach oben', -1], ['Nach unten', 1]]) {
        const action = button(label, () => moveTo(index + offset));
        action.disabled = !open[index + offset];
        actions.append(action);
      }
      let dragged = false;
      handle.addEventListener('click', () => {
        if (dragged) return;
        actions.hidden = !actions.hidden;
        handle.setAttribute('aria-expanded', String(!actions.hidden));
      });
      handle.addEventListener('keydown', event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        moveTo(index + (event.key === 'ArrowUp' ? -1 : 1));
      });
      let target;
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary) return;
        dragged = false;
        handle.setPointerCapture(event.pointerId);
        row.classList.add('task-dragging');
      });
      handle.addEventListener('pointermove', event => {
        if (!handle.hasPointerCapture(event.pointerId)) return;
        target?.classList.remove('task-drop-target');
        const candidate = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-sort-index]');
        target = candidate !== row && panel.contains(candidate) ? candidate : null;
        if (target) dragged = true;
        target?.classList.add('task-drop-target');
      });
      handle.addEventListener('pointerup', event => {
        if (handle.hasPointerCapture(event.pointerId) && target) moveTo(Number(target.dataset.sortIndex));
      });
      handle.addEventListener('lostpointercapture', () => {
        row.classList.remove('task-dragging');
        target?.classList.remove('task-drop-target');
        target = null;
      });
      if (open.length > 1) controls.append(handle);
      row.append(controls, actions);
      panel.append(row);
    });
  }
  const completed = entries.filter(item => item.done);
  let completedGroup;
  if (completed.length) {
    const group = element('details');
    completedGroup = group;
    group.append(element('summary', '', (shopping ? 'Zuletzt abgehakt' : 'Erledigt') + ' (' + completed.length + ')'));
    list(group, kind, completed.reverse(), '');
    panel.append(group);
  }
  if (taskSearch) {
    const searchText = new Map(entries.map(task => [task.id, searchKey(task.title + ' ' + (task.notes ?? ''))]));
    const rows = [...panel.querySelectorAll('.task-row')];
    const originalEmpty = [...panel.children].find(node => node.classList.contains('empty') && node !== noMatches);
    function updateTaskSearch() {
      const query = searchKey(taskQuery);
      let found = false;
      for (const row of rows) {
        row.hidden = !searchText.get(row.querySelector('[data-item-id]').dataset.itemId).includes(query);
        found ||= !row.hidden;
        const controls = row.querySelector('.task-reorder-controls');
        if (controls) controls.hidden = Boolean(query);
        if (query) {
          const actions = row.querySelector('.task-move-actions');
          if (actions) actions.hidden = true;
          row.querySelector('.task-grip')?.setAttribute('aria-expanded', 'false');
        }
      }
      if (completedGroup) {
        completedGroup.hidden = Boolean(query) && !completedGroup.querySelector('.task-row:not([hidden])');
        completedGroup.open = Boolean(query) && !completedGroup.hidden;
      }
      if (originalEmpty) originalEmpty.hidden = Boolean(query);
      noMatches.hidden = !query || found;
    }
    taskSearch.addEventListener('input', () => { taskQuery = taskSearch.value; updateTaskSearch(); });
    updateTaskSearch();
  }
  return panel;
}

let dishQuery = '';
let selectedDishId;

function dishesView() {
  const panel = card('Kochbuch');
  panel.classList.add('cookbook-card');
  const add = button('Gericht hinzufügen', () => openEditor('dishes'), 'primary');
  if (!data.dishes.length) {
    panel.append(element('p', 'empty', 'Noch keine Gerichte gespeichert.'), add);
    return panel;
  }
  const search = element('label', 'dish-search', 'Gerichte suchen');
  const input = element('input');
  input.type = 'search';
  input.value = dishQuery;
  search.append(input);
  const emptyResults = element('p', 'empty', 'Keine passenden Gerichte.');
  const register = element('div', 'dish-register');
  const toolbar = element('div', 'cookbook-toolbar');
  toolbar.append(search, add);
  panel.append(toolbar, emptyResults, register);
  const key = searchKey;
  const dishes = [...data.dishes].sort((a, b) => key(a.title).localeCompare(key(b.title), 'de-AT'));
  function updateRegister() {
    register.replaceChildren();
    const groups = new Map();
    for (const dish of dishes.filter(item => key(item.title).includes(key(dishQuery)))) {
      const first = key(dish.title)[0]?.toUpperCase();
      const letter = first && /^[A-Z]$/.test(first) ? first : '#';
      if (!groups.has(letter)) {
        const group = element('section', 'dish-group');
        group.append(element('h3', '', letter));
        groups.set(letter, group);
        register.append(group);
      }
      const open = button('', () => {
        selectedDishId = dish.id;
        const recipe = recipeView(dish);
        panel.append(recipe);
        recipe.showModal();
      }, 'dish-link');
      open.append(element('span', 'dish-name', dish.title));
      if (dish.notes || dish.attachments?.length) {
        const details = element('span', 'dish-detail-mark', '▤');
        details.setAttribute('aria-hidden', 'true');
        open.append(details, element('span', 'sr-only', 'Rezeptdetails vorhanden'));
      }
      const arrow = element('span', 'dish-arrow', '›');
      arrow.setAttribute('aria-hidden', 'true');
      open.append(arrow);
      open.dataset.dishId = dish.id;
      groups.get(letter).append(open);
    }
    emptyResults.hidden = groups.size > 0;
  }
  input.addEventListener('input', () => { dishQuery = input.value; updateRegister(); });
  updateRegister();
  const selectedDish = dishes.find(dish => dish.id === selectedDishId);
  if (selectedDish) panel.append(recipeView(selectedDish));
  return panel;
}

function recipeView(dish) {
  const recipe = element('dialog', 'recipe-dialog');
  recipe.setAttribute('aria-labelledby', 'recipe-title');
  const title = element('h2', '', dish.title);
  title.id = 'recipe-title';
  const actions = element('div', 'toolbar');
  actions.append(button('Bearbeiten', () => openEditor('dishes', dish)), button('Schließen', () => recipe.close()));
  recipe.addEventListener('close', () => {
    selectedDishId = undefined;
    recipe.remove();
    [...document.querySelectorAll('.dish-link')].find(link => link.dataset.dishId === dish.id)?.focus({ preventScroll: true });
  });
  const header = element('div', 'recipe-header');
  header.append(title, actions);
  recipe.append(header);
  if (dish.notes) recipe.append(element('p', 'dish-text', dish.notes));
  if (dish.attachments?.length) {
    const files = element('ul', 'recipe-files');
    const status = element('p', 'form-error');
    status.setAttribute('role', 'status');
    for (const file of dish.attachments) {
      const row = element('li');
      row.append(button(file.name, () => { status.textContent = ''; downloadAttachment(file, status); }));
      files.append(row);
    }
    recipe.append(element('h3', '', 'Anhänge'), files, status);
  }
  return recipe;
}

function costsView() {
  const panel = card('Kostenübersicht');
  const totals = fixedCostTotals(data.costs);
  const personal = costFilter === 'andi' || costFilter === 'elli';
  const summary = element('div', 'cost-summary');
  for (const key of ['total', 'andi', 'elli', 'shared']) {
    const tile = button('', () => {
      costFilter = key;
      costCategoryFilter = '';
      render();
      $('#cost-' + key).focus();
    }, 'cost-tile');
    tile.id = 'cost-' + key;
    tile.setAttribute('aria-pressed', String(costFilter === key));
    const annual = totals[key];
    tile.append(element('span', '', costLabel(key)),
      element('strong', '', euros(annual / 12)),
      element('span', 'time', key === 'shared' ? 'Fixkosten pro Monat (Ø)' : 'Ø pro Monat'),
      element('span', 'time', euros(annual) + ' pro Jahr'));
    summary.append(tile);
  }
  panel.append(summary);
  if (personal) {
    const contribution = data.costs.find(cost => cost.contribution && cost.person === costFilter);
    const monthlyContribution = contribution?.amountCents ?? 0;
    const monthlyTotal = totals[costFilter] / 12;
    const breakdown = element('dl', 'cost-breakdown');
    breakdown.setAttribute('aria-label', 'Monatliche Zahlungen · ' + costLabel(costFilter));
    const editContribution = button(contribution ? euros(monthlyContribution) : 'Einzahlung festlegen',
      () => openEditor('costs', contribution, undefined, false, costFilter));
    editContribution.setAttribute('aria-label', contribution ? 'Einzahlung bearbeiten · ' + euros(monthlyContribution) : 'Einzahlung festlegen');
    breakdown.append(element('dt', '', 'Eigene Fixkosten pro Monat (Ø)'), element('dd', '', euros(monthlyTotal - monthlyContribution)),
      element('dt', '', 'Einzahlung aufs Haushaltskonto'), element('dd'));
    breakdown.lastElementChild.append(editContribution);
    breakdown.append(element('dt', 'cost-breakdown-total', 'Zahlungen pro Monat (Ø)'), element('dd', 'cost-breakdown-total', euros(monthlyTotal)));
    panel.append(breakdown);
  }
  if (costFilter === 'shared') {
    const budget = element('section', 'task-list-group');
    budget.append(element('h3', '', 'Monatliche Einzahlungen'));
    for (const person of ['andi', 'elli']) {
      const contribution = data.costs.find(cost => cost.contribution && cost.person === person);
      const label = people[person] + (contribution ? ' · ' + euros(contribution.amountCents) : ' · Betrag festlegen');
      budget.append(button(label, () => openEditor('costs', contribution, undefined, false, person)));
    }
    const remaining = totals.budget - totals.shared;
    budget.append(element('p', 'time', (remaining < 0 ? 'Fehlbetrag' : 'Übrig') + ' pro Monat (Ø) · ' + euros(Math.abs(remaining) / 12)));
    panel.append(budget);
  }
  panel.append(element('h3', '', costFilter === 'shared' ? 'Ausgaben vom Haushaltskonto' : costFilter === 'total' ? 'Zahlungen von euch beiden' : costLabel(costFilter)),
    button(costFilter === 'shared' ? 'Ausgabe hinzufügen' : 'Fixkosten hinzufügen', () => openEditor('costs'), 'primary'));
  const entries = data.costs.filter(cost => costFilter === 'total' ? cost.person !== 'shared' : cost.person === costFilter && (!personal || !cost.contribution));
  if (!entries.length) {
    panel.append(element('p', 'empty', 'Keine Fixkosten in dieser Auswahl.'));
    return panel;
  }
  const groups = new Map();
  for (const cost of entries) {
    const category = cost.contribution ? 'Einzahlungen' : cost.costCategory?.trim() || 'Ohne Kategorie';
    const key = cost.contribution ? 'contribution' : 'category:' + category.toLocaleLowerCase('de-AT');
    if (!groups.has(key)) groups.set(key, { title: category, costs: [] });
    groups.get(key).costs.push(cost);
  }
  const filters = element('div', 'toolbar cost-filters');
  const searchLabel = element('label', 'list-search', 'Fixkosten suchen');
  const search = element('input');
  search.type = 'search';
  search.value = costQuery;
  searchLabel.append(search);
  const categoryLabel = element('label', 'list-search', 'Kategorie');
  const categorySelect = element('select');
  categorySelect.append(new Option('Alle Kategorien', ''));
  categoryLabel.append(categorySelect);
  filters.append(searchLabel, categoryLabel);
  const emptyResults = element('p', 'empty', 'Keine passenden Fixkosten.');
  emptyResults.setAttribute('role', 'status');
  panel.append(filters, emptyResults);
  const searchable = [];
  for (const [key, { title, costs }] of [...groups.entries()].sort((a, b) => a[1].title.localeCompare(b[1].title, 'de-AT'))) {
    categorySelect.append(new Option(title, key));
    const group = element('section', 'cost-category');
    const heading = element('h4', '', title);
    const subtotal = element('span', 'time');
    heading.append(subtotal);
    group.append(heading);
    const rows = [];
    for (const cost of costs) {
      const row = element('div', 'row');
      const edit = button(cost.title, () => openEditor('costs', cost), 'item-title');
      edit.setAttribute('aria-label', cost.title + ' bearbeiten');
      const amount = element('div', 'cost-amount');
      amount.append(element('strong', '', euros(cost.amountCents) + ' ' + frequencyLabels[cost.frequency]));
      if (cost.frequency !== 'monthly') amount.append(element('span', 'time', euros(monthlyCostCents(cost)) + ' pro Monat (Ø)'));
      row.append(edit, element('span', 'badge ' + cost.person, costLabel(cost.person)), amount);
      group.append(row);
      rows.push({ row, text: searchKey(cost.title + ' ' + title), monthly: monthlyCostCents(cost) });
    }
    panel.append(group);
    searchable.push({ key, group, subtotal, rows });
  }
  if (!groups.has(costCategoryFilter)) costCategoryFilter = '';
  categorySelect.value = costCategoryFilter;
  function updateCostsSearch() {
    const query = searchKey(costQuery);
    for (const { key, group, subtotal, rows } of searchable) {
      const selected = !costCategoryFilter || key === costCategoryFilter;
      let total = 0;
      let hasMatches = false;
      for (const { row, text, monthly } of rows) {
        row.hidden = !selected || !text.includes(query);
        if (!row.hidden) {
          hasMatches = true;
          total += monthly;
        }
      }
      group.hidden = !hasMatches;
      subtotal.textContent = euros(total) + ' pro Monat (Ø)';
    }
    emptyResults.hidden = searchable.some(({ group }) => !group.hidden);
  }
  search.addEventListener('input', () => { costQuery = search.value; updateCostsSearch(); });
  categorySelect.addEventListener('change', () => { costCategoryFilter = categorySelect.value; updateCostsSearch(); });
  updateCostsSearch();
  return panel;
}

function render() {
  $('#heading').textContent = labels[view];
  $('#subtitle').textContent = format(today, { dateStyle: 'full' });
  moreNavigation.classList.toggle('contains-current', view === 'dishes' || view === 'costs');
  for (const node of document.querySelectorAll('[data-view]')) {
    if (node.dataset.view === view) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  const content = view === 'today' ? todayView() : view === 'calendar' ? calendarView() : view === 'dishes' ? dishesView() : view === 'costs' ? costsView() : listView(view);
  const notice = $('.notice');
  document.body.append(notice);
  $('#view').replaceChildren(content);
  const sheet = $('.calendar-day-sheet');
  if (sheet) {
    sheet.append(notice);
    sheet.showModal();
  }
  $('.recipe-dialog')?.showModal();
}

async function updatePushStatus() {
  if (!pushStatus) return;
  try {
    const current = await readState();
    const previous = JSON.stringify(lastPush);
    lastPush = current?.lastPush ?? null;
    if (view === 'today' && previous !== JSON.stringify(lastPush)) render();
  } catch {
    // Keep the last known status while disconnected.
  }
}

function changeView(next) {
  if (next !== 'dishes') selectedDishId = undefined;
  if (next !== 'calendar') calendarDayOpen = false;
  view = next;
  if (next === 'today' && pushStatus) void updatePushStatus();
  setMoreNavigation(false);
  if (!undoAction) hideNotice();
  render();
  $('#heading').focus();
}

for (const node of document.querySelectorAll('[data-view]')) node.addEventListener('click', () => changeView(node.dataset.view));
$('#profile').addEventListener('change', async () => {
  await loadCalendarPreferences();
  render();
});
if (matchMedia('(min-width: 900px)').matches) view = 'calendar';
try {
  $('#view').textContent = 'Haushalt wird geladen …';
  await initialize();
  await loadCalendarPreferences();
  render();
} catch {
  $('#view').textContent = 'Haushalt konnte nicht geladen werden. Lade die Seite erneut.';
  for (const control of document.querySelectorAll('[data-view], #profile, #more-navigation')) control.disabled = true;
}
