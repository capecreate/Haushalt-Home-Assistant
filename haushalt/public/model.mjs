export function dateKey(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
}

export function shiftDay(day, count) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

export function occursOn(event, day) {
  if (event.excludedDates?.includes(day)) return false;
  if (day < event.date || (event.until && day > event.until)) return false;
  if (day === event.date) return true;
  switch (event.repeat) {
    case 'daily': return true;
    case 'weekly': return (Date.parse(day) - Date.parse(event.date)) % 604800000 === 0;
    case 'monthly': return day.slice(8) === event.date.slice(8);
    case 'yearly': return day.slice(5) === event.date.slice(5);
    default: return false;
  }
}

export function setReminder(item, person, value) {
  const reminders = { ...item.reminders };
  if (value) reminders[person] = value;
  else delete reminders[person];
  return { ...item, reminders };
}

export function advanceRecurringTask(task, today) {
  if (!task.done || !task.repeat || !task.date) return task;
  const start = task.date > today ? task.date : today;
  for (let offset = 1; offset <= 8 * 366; offset++) {
    const date = shiftDay(start, offset);
    if (date.length !== 10 || (task.until && date > task.until)) break;
    if (!occursOn(task, date)) continue;
    const days = (Date.parse(date) - Date.parse(task.date)) / 86400000;
    const reminders = Object.fromEntries(Object.entries(task.reminders ?? {}).map(([person, value]) =>
      [person, shiftDay(value.slice(0, 10), days) + value.slice(10)]));
    return { ...task, date, done: false, reminders };
  }
  return task;
}

export function calendarEntriesOn(entries, day, showBirthdays) {
  return entries.filter(item => (showBirthdays || !item.birthday) && occursOn(item, day))
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
}

export function calendarTasksOn(tasks, day, visible) {
  return visible ? tasks.filter(task => !task.done && task.date === day) : [];
}

export function moveOpenTask(tasks, listId, taskId, targetId, direction, visibleIds) {
  const visible = new Set(visibleIds);
  const eligible = task => (listId === undefined || task.listId === listId) && !task.done && visible.has(task.id);
  const ordered = tasks.filter(eligible);
  const from = ordered.findIndex(task => task.id === taskId);
  const to = ordered.findIndex(task => task.id === targetId);
  if (from < 0 || to < 0 || from === to) return null;
  if (Math.sign(to - from) !== direction) return tasks;
  ordered.splice(to, 0, ordered.splice(from, 1)[0]);
  let index = 0;
  return tasks.map(task => eligible(task) ? ordered[index++] : task);
}

export function retainRecentCompleted(items, previous = items, groupOf = () => '', keepAll = new Set()) {
  const completed = new Map(items.filter(item => item.done).map(item => [item.id, item]));
  const ordered = [];
  for (const item of previous) {
    const current = completed.get(item.id);
    if (!item.done || !current || groupOf(item) !== groupOf(current)) continue;
    ordered.push(current);
    completed.delete(item.id);
  }
  ordered.push(...completed.values());
  const counts = new Map();
  const recent = ordered.reverse().filter(item => {
    const group = groupOf(item);
    if (keepAll.has(group)) return true;
    const count = counts.get(group) ?? 0;
    if (count === 5) return false;
    counts.set(group, count + 1);
    return true;
  });
  return [...items.filter(item => !item.done), ...recent.reverse()];
}

export function retainCompletedTasks(tasks, taskLists, previous = tasks) {
  const checklists = new Set(taskLists.filter(list => list.type === 'checklist').map(list => list.id));
  return retainRecentCompleted(tasks, previous, task => task.listId, checklists);
}

export function validCalendarEndTime(time, endTime) {
  if (endTime === undefined || endTime === '') return true;
  const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return typeof time === 'string' && clockTime.test(time)
    && typeof endTime === 'string' && clockTime.test(endTime) && endTime > time;
}

export function birthdayDate(day, month, year) {
  const date = [(year || '0004'), month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (year && year < '0001')) return null;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

export function birthdayAge(entry, day) {
  return entry.birthday && entry.birthYear && day ? Number(day.slice(0, 4)) - entry.birthYear : null;
}

export function normalizeHousehold(data) {
  const taskLists = data.taskLists ?? [{ id: 'household', title: 'Haushalt' }];
  return {
    ...data,
    taskLists,
    tasks: data.tasks.map(task => task.listId ? task : { ...task, listId: taskLists[0].id }),
    dishes: (data.dishes ?? []).map(({ id, title, notes, attachments }) => ({
      id, title, notes: notes ?? '', ...(attachments && { attachments }),
    })),
    costs: data.costs ?? [],
  };
}

export const paymentsPerYear = Object.freeze({ monthly: 12, quarterly: 4, annual: 1 });

export function monthlyCostCents(cost) {
  return cost.amountCents * paymentsPerYear[cost.frequency] / 12;
}

export function searchKey(value) {
  return value.trim().toLocaleLowerCase('de-AT').normalize('NFD').replace(/\p{M}/gu, '');
}

export function copyChecklistTasks(tasks, sourceId, targetId, newId) {
  return tasks.filter(task => task.listId === sourceId).map(({ reminders, ...task }) =>
    ({ ...task, id: newId(), listId: targetId, done: false }));
}

export function euroCents(value) {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents || null;
}

export function fixedCostTotals(costs) {
  const totals = { andi: 0, elli: 0, shared: 0, total: 0, budget: 0 };
  for (const cost of costs) {
    const annual = cost.amountCents * paymentsPerYear[cost.frequency];
    totals[cost.person] += annual;
    if (cost.contribution) totals.budget += annual;
  }
  totals.total = totals.andi + totals.elli;
  return totals;
}

export function batchTitles(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export const maxAttachmentBytes = 20_000_000;
export const maxAttachments = 2;

export function validAttachments(files, limit = maxAttachments) {
  return Array.isArray(files) && files.length <= limit && files.every(file =>
    file && typeof file.name === 'string' && file.name.trim() && file.name.length <= 255
      && !/[\x00-\x1f\\/]/.test(file.name)
      && typeof file.id === 'string' && /^[a-f0-9]{64}$/.test(file.id));
}

export function mergeIndependentEntries(before, pending, latest, overwrite = false) {
  const previous = new Map(before.map(entry => [entry.id, entry]));
  const desired = new Map(pending.map(entry => [entry.id, entry]));
  const current = new Map(latest.map(entry => [entry.id, entry]));
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  for (const id of new Set([...previous.keys(), ...desired.keys()])) {
    if (same(previous.get(id), desired.get(id))) continue;
    if (!overwrite && !same(previous.get(id), current.get(id))) return null;
    if (desired.has(id)) current.set(id, desired.get(id));
    else current.delete(id);
  }
  return [...current.values()];
}

export function changeSeriesOccurrence(calendar, seriesId, day, replacement) {
  const series = calendar.find(entry => entry.id === seriesId);
  if (!series?.repeat || !occursOn(series, day)) return null;
  const updated = calendar.map(entry => entry.id === seriesId
    ? { ...entry, excludedDates: [...(entry.excludedDates ?? []), day] }
    : entry);
  if (!replacement) return updated;
  const { excludedDates, ...single } = replacement;
  return [...updated, { ...single, repeat: '', until: '', seriesId, originalDate: day, reminderSourceId: series.reminderSourceId ?? series.id }];
}

export function changeSeriesFrom(calendar, seriesId, day, replacement) {
  const series = calendar.find(entry => entry.id === seriesId);
  if (!series?.repeat || !occursOn(series, day)) return null;
  const before = date => date < day;
  const split = day !== series.date;
  const following = replacement && {
    ...replacement,
    id: split ? replacement.id : series.id,
    reminderSourceId: series.reminderSourceId ?? series.id,
    excludedDates: (series.excludedDates ?? []).filter(date => !before(date)),
  };
  const entries = [];
  for (const entry of calendar) {
    if (entry.id === seriesId) {
      if (split) entries.push({ ...entry, until: shiftDay(day, -1), excludedDates: (entry.excludedDates ?? []).filter(before) });
      if (following) entries.push(following);
    } else if (entry.seriesId !== seriesId || before(entry.originalDate ?? entry.date)) entries.push(entry);
    else if (following) entries.push({ ...entry, seriesId: following.id });
  }
  return entries;
}

export function changedEditorFields(base, pending, latest, fields) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  return fields.filter(field => !same(pending?.[field], latest?.[field])
    && (!same(base?.[field], latest?.[field]) || !same(base?.[field], pending?.[field])));
}
