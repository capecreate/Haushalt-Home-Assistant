const periods = ['Herbstferien', 'Weihnachtsferien', 'Semesterferien', 'Osterferien', 'Pfingstferien', 'Sommerferien'];
const months = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const datePart = '(\\d{1,2})\\.\\s*(' + months.join('|') + ')\\s+(\\d{4})';
const retryInterval = 14 * 24 * 60 * 60 * 1000;

function isoDate(day, month, year) {
  const iso = year + '-' + String(months.indexOf(month) + 1).padStart(2, '0') + '-' + day.padStart(2, '0');
  const parsed = new Date(iso);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

export function parseSchoolHolidays(html, year) {
  const text = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xA0;/gi, ' ')
    .replace(/&auml;/gi, 'ä').replace(/&ouml;/g, 'ö').replace(/&Ouml;/g, 'Ö')
    .replace(/\s+/gu, ' ');
  const heading = new RegExp('Schulferien in Österreich im Schuljahr ' + year + '\\s*/\\s*' + (year + 1));
  const page = heading.exec(text);
  if (!page) return null;
  let sections = text.slice(page.index + page[0].length);
  const ranges = [];
  for (const [index, title] of periods.entries()) {
    const start = sections.indexOf(title);
    if (start < 0) return null;
    sections = sections.slice(start + title.length);
    const next = index < periods.length - 1 ? sections.indexOf(periods[index + 1]) : sections.length;
    if (next < 0) return null;
    const block = sections.slice(0, next);
    const matches = [...block.matchAll(new RegExp(datePart + '\\s*(?:bis|[–-])\\s*' + datePart, 'g'))];
    const candidates = matches.filter((match, position) => {
      if (title !== 'Semesterferien' && title !== 'Sommerferien') return true;
      const end = match.index + match[0].length;
      return /\bOberösterreich\b/.test(block.slice(end, matches[position + 1]?.index));
    });
    if (candidates.length !== 1) return null;
    const [, firstDay, firstMonth, firstYear, lastDay, lastMonth, lastYear] = candidates[0];
    const from = isoDate(firstDay, firstMonth, firstYear);
    const to = isoDate(lastDay, lastMonth, lastYear);
    if (!from || !to || from > to || from < year + '-09-01' || to > (year + 1) + '-09-30'
      || (ranges.length && from <= ranges.at(-1)[1])) return null;
    ranges.push([from, to, title]);
  }
  return ranges;
}

export function schoolYearToRefresh(now, cache) {
  const [yearText, month] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit',
  }).format(now).split('-');
  const year = Number(yearText) - (Number(month) < 6 ? 1 : 0);
  if (year <= 2026 || cache.years[year]) return null;
  if (cache.attempt?.year === year && now - cache.attempt.time < retryInterval) return null;
  return year;
}

export async function refreshSchoolHolidays(store, now = new Date(), request = fetch) {
  const cache = store.readSchoolHolidays();
  const year = schoolYearToRefresh(now, cache);
  if (!year) return;
  const attempt = { year, time: now.getTime() };
  store.writeSchoolHolidays({ ...cache, attempt });
  const suffix = value => String(value).slice(-2);
  const url = 'https://www.bmb.gv.at/Themen/schule/schulpraxis/termine/ferientermine_' + suffix(year) + '_' + suffix(year + 1) + '.html';
  try {
    const response = await request(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let html = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) {
        await reader.cancel();
        return;
      }
      html += decoder.decode(value, { stream: true });
    }
    const ranges = parseSchoolHolidays(html + decoder.decode(), year);
    if (ranges) {
      store.writeSchoolHolidays({ attempt, years: { ...cache.years, [year]: ranges } });
      console.log('Updated Upper Austrian school holidays for ' + year + '/' + (year + 1));
    } else console.warn('School holiday source did not contain a complete Upper Austrian calendar for ' + year);
  } catch {
    console.warn('School holiday refresh failed for ' + year);
  }
}
