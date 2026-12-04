import { setReminder } from './public/model.mjs';

export function ingressProfile(address, userId, options) {
  const { andi_user_id: andi, elli_user_id: elli } = options;
  if (address !== '172.30.32.2' || !userId || !andi || !elli || andi === elli) return null;
  if (userId === andi) return 'andi';
  if (userId === elli) return 'elli';
  return null;
}

export function isolateReminders(data, profile) {
  const onlyOwn = entry => setReminder({ ...entry, reminders: {} }, profile, entry.reminders?.[profile]);
  return { ...data, calendar: data.calendar.map(onlyOwn), tasks: data.tasks.map(onlyOwn) };
}

export function mergeReminders(data, previous, profile) {
  const other = profile === 'andi' ? 'elli' : 'andi';
  const restore = kind => {
    const current = new Map(previous[kind].map(entry => [entry.id, entry]));
    return data[kind].map(entry => {
      const source = current.get(entry.seriesId) ?? current.get(entry.reminderSourceId);
      const old = current.get(entry.id) ?? source;
      return setReminder(entry, other, old?.reminders?.[other]);
    });
  };
  return { ...data, calendar: restore('calendar'), tasks: restore('tasks') };
}
