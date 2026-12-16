/**
 * Hannah's audit schedule, for Tresor to read (Safety Simplified Ltd)
 *
 * A small Apps Script web app that does one thing: when Tresor asks with the right key, it gives back what is typed in
 * the "Audit Schedule - MONTH YEAR" sheets in the audit planner folder. It only reads. It cannot change a sheet, and it
 * gives nothing else from Drive.
 *
 * Setup (once, by anyone who can open the audit planner folder):
 *   1. script.google.com > New project > paste this in > set FOLDER_ID (the end of the folder's web address).
 *   2. Run "setup" and accept the permissions.
 *   3. Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone > Deploy. Copy the web app URL.
 *   4. Paste that URL into LINK_URL below, run "link", and copy the line it prints into Railway
 *      (tresor > web > Variables) as SCHEDULE_URL. It holds the key, so treat it like a password.
 */
var FOLDER_ID = '';
var LINK_URL = '';

function doGet() { return ContentService.createTextOutput('Audit schedule reader is running.'); }

function doPost(e) {
  var out;
  try {
    var d = JSON.parse(e.postData.contents), key = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!key || String(d.key) !== key) out = { ok: false, error: 'Not authorised.' };
    else out = { ok: true, files: files_(d.months || []) };
  } catch (err) { out = { ok: false, error: 'Schedule reader error: ' + err.message }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// Sheets named "Audit Schedule" for the months asked for, e.g. ["DECEMBER 2026", "JANUARY 2027"].
function files_(months) {
  var want = months.map(function (m) { return String(m).toUpperCase(); }), out = [];
  var it = DriveApp.getFolderById(FOLDER_ID).getFilesByType(MimeType.GOOGLE_SHEETS);
  while (it.hasNext()) {
    var f = it.next(), name = f.getName(), up = name.toUpperCase().replace(/\s+/g, ' ');
    if (up.indexOf('AUDIT SCHEDULE') < 0 || !want.some(function (m) { return up.indexOf(m) >= 0; })) continue;
    out.push({ id: f.getId(), name: name, url: f.getUrl(), updated: f.getLastUpdated().toISOString(),
      tabs: SpreadsheetApp.openById(f.getId()).getSheets().filter(function (s) { return !s.isSheetHidden(); }).map(function (s) {
        var r = s.getLastRow(), c = Math.min(s.getLastColumn(), 12);
        return { name: s.getName(), rows: r && c ? s.getRange(1, 1, r, c).getDisplayValues() : [] };
      }) });
  }
  return out;
}

function setup() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('KEY')) p.setProperty('KEY', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  var now = new Date(), m = Utilities.formatDate(now, 'Europe/London', 'MMMM yyyy');
  Logger.log('Folder: ' + DriveApp.getFolderById(FOLDER_ID).getName() + '. Sheets found for ' + m + ': ' + files_([m]).length);
}
function link() {
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(LINK_URL)) return Logger.log('Paste the web app URL (it ends in /exec) into LINK_URL first.');
  Logger.log(LINK_URL + '?key=' + PropertiesService.getScriptProperties().getProperty('KEY'));
}
