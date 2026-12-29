// Calendar dates in a store's own time zone.
const DEFAULT_TIME_ZONE = process.env.DEFAULT_TIME_ZONE || 'America/New_York';
const DAY = 24 * 60 * 60 * 1000;

function validTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch { return null; }
}

// Today's date where the store is, as YYYY-MM-DD.
function today(timeZone, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: validTimeZone(timeZone) || DEFAULT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const get = type => parts.find(p => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// A DATE column or a YYYY-MM-DD string, as YYYY-MM-DD.
function dateOnly(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && dateOnly(parsed) === value;
}

function daysUntil(date, timeZone, now) {
  return Math.round((new Date(`${dateOnly(date)}T00:00:00Z`) - new Date(`${today(timeZone, now)}T00:00:00Z`)) / DAY);
}

// The moment a store's clock shows this date and time (HH:MM).
function zonedTime(date, time, timeZone) {
  const zone = validTimeZone(timeZone) || DEFAULT_TIME_ZONE;
  const wanted = new Date(`${date}T${time}:00Z`).getTime();
  const shown = moment => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(new Date(moment)).map(p => [p.type, p.value]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  };
  // The second pass settles dates where the clocks change.
  let moment = wanted - (shown(wanted) - wanted);
  moment -= shown(moment) - wanted;
  return new Date(moment);
}

function addDays(date, days) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return dateOnly(next);
}

module.exports = { zonedTime, addDays, DEFAULT_TIME_ZONE, validTimeZone, today, dateOnly, isCalendarDate, daysUntil };
