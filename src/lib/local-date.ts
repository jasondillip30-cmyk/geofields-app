// Q11 F-11 / F-12: date inputs default to the user's own calendar day, not the UTC day.
// toISOString() rolls over to tomorrow after about 6:00 PM in Chicago (UTC-6).
export function localDateInputValue(now: Date = new Date()) {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
