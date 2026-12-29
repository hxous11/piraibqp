// The script behind the "piraibqp users" Google Sheet (Extensions > Apps Script in that sheet; not part of the app).
// Deployed as a web app (run as: me, access: anyone), it takes {"email": "..."} and adds the address once.
// The answer is the same for a new and a known address, so it cannot be used to find out who is on the list.
/** @OnlyCurrentDoc */ // may use this one sheet, none of the account's others
const MAX_ROWS = 50000;

function doPost(e) {
  let email = "";
  try {
    email = String(JSON.parse(e.postData.contents).email || "").trim().toLowerCase();
  } catch (err) {}
  if (email.length > 254 || !/^[a-z0-9][a-z0-9._%+'-]{0,63}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(email)) return answer(false);
  const lock = LockService.getScriptLock(); // two people at the same moment: one after the other
  if (!lock.tryLock(20000)) return answer(false);
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    const last = sheet.getLastRow();
    if (last > MAX_ROWS) return answer(false);
    const known = last > 1 ? sheet.getRange(2, 1, last - 1, 1).getValues() : [];
    if (!known.some(function (r) { return same(r[0]) === same(email); })) {
      sheet.getRange(last + 1, 1).setNumberFormat("@").setValue(email);
      sheet.getRange(last + 1, 2).setNumberFormat("yyyy-mm-dd hh:mm").setValue(new Date());
      SpreadsheetApp.flush();
    }
    return answer(true);
  } finally {
    lock.releaseLock();
  }
}

/** One inbox, one form: capitals never matter, and Gmail ignores dots and anything after a plus. */
function same(address) {
  const parts = String(address).trim().toLowerCase().split("@");
  if (parts[1] === "googlemail.com") parts[1] = "gmail.com";
  if (parts[1] === "gmail.com") parts[0] = parts[0].split("+")[0].replace(/\./g, "");
  return parts.join("@");
}

function answer(ok) {
  return ContentService.createTextOutput(JSON.stringify({ ok: ok })).setMimeType(ContentService.MimeType.JSON);
}
