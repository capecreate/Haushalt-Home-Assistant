import { shiftDay } from './model.mjs';

// Nationwide public holidays: Austrian Arbeitsruhegesetz, § 7.
const fixedHolidays = new Map([
  ['01-01', 'Neujahr'],
  ['01-06', 'Heilige Drei Könige'],
  ['05-01', 'Staatsfeiertag'],
  ['08-15', 'Mariä Himmelfahrt'],
  ['10-26', 'Nationalfeiertag'],
  ['11-01', 'Allerheiligen'],
  ['12-08', 'Mariä Empfängnis'],
  ['12-25', 'Christtag'],
  ['12-26', 'Stefanitag'],
]);

const easterHolidays = [
  [1, 'Ostermontag'],
  [39, 'Christi Himmelfahrt'],
  [50, 'Pfingstmontag'],
  [60, 'Fronleichnam'],
];

// Federal Ministry of Education, school year 2026/27, Upper Austria.
// Dates are inclusive. School-specific days off are outside this dataset.
const vacations = [
  ['2026-10-27', '2026-10-31', 'Herbstferien'],
  ['2026-12-24', '2027-01-06', 'Weihnachtsferien'],
  ['2027-02-15', '2027-02-20', 'Semesterferien'],
  ['2027-03-20', '2027-03-29', 'Osterferien'],
  ['2027-05-15', '2027-05-17', 'Pfingstferien'],
  ['2027-07-10', '2027-09-12', 'Sommerferien'],
];

const movableByYear = new Map();

function movableHolidays(year) {
  if (movableByYear.has(year)) return movableByYear.get(year);
  // Gregorian computus (Meeus/Jones/Butcher).
  const goldenYear = year % 19;
  const century = Math.floor(year / 100);
  const yearInCentury = year % 100;
  const leapCenturies = Math.floor(century / 4);
  const lunarCorrection = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const moon = (19 * goldenYear + century - leapCenturies - lunarCorrection + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(yearInCentury / 4) - moon - (yearInCentury % 4)) % 7;
  const adjustment = Math.floor((goldenYear + 11 * moon + 22 * weekday) / 451);
  const offset = moon + weekday - 7 * adjustment + 114;
  const month = Math.floor(offset / 31);
  const day = offset % 31 + 1;
  const easter = year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  const holidays = new Map(easterHolidays.map(([days, title]) => [shiftDay(easter, days), title]));
  movableByYear.set(year, holidays);
  return holidays;
}

export function publicDatesOn(day, additionalVacations = []) {
  const holiday = fixedHolidays.get(day.slice(5)) ?? movableHolidays(Number(day.slice(0, 4))).get(day);
  const vacation = [...additionalVacations, ...vacations].find(([start, end]) => day >= start && day <= end);
  const entries = [];
  if (holiday) entries.push({ category: 'holiday', title: holiday });
  if (vacation) entries.push({ category: 'vacation', title: vacation[2] });
  return entries;
}
