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

export function normalizeHousehold(data) {
  const taskLists = data.taskLists ?? [{ id: 'household', title: 'Haushalt' }];
  return {
    ...data,
    taskLists,
    tasks: data.tasks.map(task => task.listId ? task : { ...task, listId: taskLists[0].id }),
    dishes: (data.dishes ?? []).map(({ id, title, notes }) => ({ id, title, notes: notes ?? '' })),
    costs: data.costs ?? [],
  };
}

export const paymentsPerYear = Object.freeze({ monthly: 12, quarterly: 4, annual: 1 });

export function euroCents(value) {
  const match = /^(\d{1,7})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents || null;
}

export function fixedCostTotals(costs) {
  const totals = { andi: 0, elli: 0, shared: 0, total: 0 };
  for (const cost of costs) {
    const annual = cost.amountCents * paymentsPerYear[cost.frequency];
    totals[cost.person] += annual;
    totals.total += annual;
  }
  return totals;
}

export function batchTitles(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}
