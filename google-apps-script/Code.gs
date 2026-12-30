const SPREADSHEET_ID = 'REPLACE_WITH_GOOGLE_SHEET_ID';

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(event) {
  try {
    const params = event.parameter || {};
    if (params.action === 'publicSchedule') {
      return jsonResponse({ ok: true, data: getPublicSchedule(params.startDate, params.endDate) });
    }
    return jsonResponse({ ok: false, error: 'UNKNOWN_ACTION' });
  } catch (error) {
    return jsonResponse({ ok: false, error: error.message || 'SERVER_ERROR' });
  }
}

function doPost(event) {
  try {
    const body = JSON.parse(event.postData.contents || '{}');
    let data;

    if (body.action === 'createReservation') data = createReservation(body);
    else if (body.action === 'cancelReservations') data = cancelReservations(body.email);
    else if (body.action === 'adminLogin') data = adminLogin(body.password);
    else if (body.action === 'adminData') data = getAdminData(body.token);
    else if (body.action === 'updateReservationStatus') data = updateReservationStatus(body.token, body.id, body.status);
    else if (body.action === 'removeReservation') data = removeReservation(body.token, body.id);
    else if (body.action === 'setBlockedSlot') data = setBlockedSlot(body.token, body);
    else throw new Error('UNKNOWN_ACTION');

    return jsonResponse({ ok: true, data: data });
  } catch (error) {
    return jsonResponse({ ok: false, error: error.message || 'SERVER_ERROR' });
  }
}

function spreadsheet() {
  return SPREADSHEET_ID === 'REPLACE_WITH_GOOGLE_SHEET_ID'
    ? SpreadsheetApp.getActiveSpreadsheet()
    : SpreadsheetApp.openById(SPREADSHEET_ID);
}

function sheet(name) {
  const target = spreadsheet().getSheetByName(name);
  if (!target) throw new Error('SHEET_NOT_FOUND:' + name);
  return target;
}

function setAdminPasswordHash() {
  const password = '請在這裡設定正式管理密碼';
  const hash = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    password,
    Utilities.Charset.UTF_8
  ).map(byte => ('0' + (byte & 255).toString(16)).slice(-2)).join('');
  PropertiesService.getScriptProperties().setProperty('BOOKIT_ADMIN_PASSWORD_HASH', hash);
  console.log(hash);
}

function rowsAsObjects(name) {
  const target = sheet(name);
  const values = target.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0];
  return values.slice(1).filter(row => row.some(value => value !== '')).map(row => {
    const item = {};
    headers.forEach((header, index) => item[String(header)] = row[index]);
    return item;
  });
}

function setupSheets() {
  const ss = spreadsheet();

  const definitions = {
    Areas: [['id', 'name', 'capacity', 'is_active'], [1, '共備交流A區', 4, true], [2, '吧檯聊聊區', 4, true], [3, '共備交流B區', 4, true], [4, '策展區', 4, true], [5, '沙發交流區', 8, true], [6, '全區', 26, true]],
    Periods: [['id', 'name', 'time', 'sort_order'], [0, '早自習', '07:45–08:20', 0], [1, '第 1 節', '08:35–09:20', 1], [2, '第 2 節', '09:30–10:15', 2], [3, '第 3 節', '10:25–11:10', 3], [4, '第 4 節', '11:20–12:05', 4], [5, '第 5 節', '13:25–14:10', 5], [6, '第 6 節', '14:20–15:05', 6], [7, '第 7 節', '15:15–16:00', 7], [8, '第 8 節', '16:10–16:55', 8]],
    Purposes: [['id', 'name', 'requires_approval'], [1, '親師交流', false], [2, '教師共備', false], [3, '領域會議', false], [4, '跨域討論', false], [5, '研習成長', false], [6, '教師會', false], [7, '家長會', false], [8, '全區，須審核', true]],
    Reservations: [['id', 'date', 'periodId', 'area', 'purpose', 'name', 'email', 'people', 'status', 'createdAt', 'reviewedAt', 'adminNote']],
    BlockedSlots: [['date', 'periodId', 'area', 'reason', 'createdAt']],
  };

  Object.keys(definitions).forEach(name => {
    let target = ss.getSheetByName(name);
    if (!target) target = ss.insertSheet(name);
    target.clear();
    target.getRange(1, 1, definitions[name].length, definitions[name][0].length).setValues(definitions[name]);
  });
}

function dateText(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  const text = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  return '';
}

function getPublicSchedule(startDate, endDate) {
  const reservations = rowsAsObjects('Reservations').filter(row => {
    const bookingDate = dateText(row.date);
    return bookingDate >= startDate && bookingDate <= endDate && row.status !== 'rejected';
  });
  const blocked = rowsAsObjects('BlockedSlots');

  return {
    areas: rowsAsObjects('Areas').filter(row => row.is_active !== false),
    periods: rowsAsObjects('Periods'),
    purposes: rowsAsObjects('Purposes'),
    reservations: reservations.map(row => ({
      date: dateText(row.date),
      periodId: Number(row.periodId),
      area: row.area,
      people: Number(row.people)
    })),
    blocked: blocked.map(row => ({ date: dateText(row.date), periodId: Number(row.periodId), area: row.area }))
  };
}

function createReservation(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const date = String(body.date || '').trim();
    const periodId = Number(body.periodId);
    const area = String(body.area || '').trim();
    const purpose = String(body.purpose || '').trim();
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const people = Number(body.people);
    const day = new Date(date + 'T12:00:00').getDay();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || day === 0 || day === 6) throw new Error('ONLY_WEEKDAYS');
    if (date < Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd')) throw new Error('PAST_DATE');
    if (!name || !/^[^@]+@[^@]+\.[^@]+$/.test(email) || people < 1) throw new Error('INVALID_CONTACT');

    const areas = rowsAsObjects('Areas');
    const areaRow = areas.find(row => row.name === area && row.is_active !== false);
    if (!areaRow) throw new Error('INVALID_AREA');
    if (people > Number(areaRow.capacity)) throw new Error('INVALID_PEOPLE');

    const blocked = rowsAsObjects('BlockedSlots').some(row => row.date === date && Number(row.periodId) === periodId && row.area === area);
    if (blocked) throw new Error('BLOCKED_SLOT');

    const reservations = rowsAsObjects('Reservations');
    const occupied = reservations
      .filter(row => row.date === date && Number(row.periodId) === periodId && row.area === area && row.status !== 'rejected')
      .reduce((sum, row) => sum + Number(row.people || 0), 0);

    if (occupied + people > Number(areaRow.capacity)) throw new Error('FULL_SLOT');

    const target = sheet('Reservations');
    const id = Utilities.getUuid();
    target.appendRow([id, date, periodId, area, purpose, name, email, people, 'pending', new Date(), '', '']);
    return { id, status: 'pending' };
  } finally {
    lock.releaseLock();
  }
}

function cancelReservations(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) throw new Error('INVALID_EMAIL');

  const target = sheet('Reservations');
  const values = target.getDataRange().getValues();
  let deleted = 0;

  for (let index = values.length - 1; index >= 1; index--) {
    if (String(values[index][6] || '').trim().toLowerCase() === normalized) {
      target.deleteRow(index + 1);
      deleted++;
    }
  }
  return { deleted };
}

function passwordHash(password) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(password), Utilities.Charset.UTF_8);
  return bytes.map(byte => ('0' + (byte & 255).toString(16)).slice(-2)).join('');
}

function adminLogin(password) {
  const expectedHash = PropertiesService.getScriptProperties().getProperty('BOOKIT_ADMIN_PASSWORD_HASH');
  if (!expectedHash) throw new Error('ADMIN_NOT_CONFIGURED');
  if (passwordHash(password) !== expectedHash) throw new Error('INVALID_ADMIN');

  const token = Utilities.getUuid();
  CacheService.getScriptCache().put('admin:' + token, '1', 3600);
  return { token };
}

function requireAdmin(token) {
  if (!token || CacheService.getScriptCache().get('admin:' + token) !== '1') throw new Error('UNAUTHORIZED');
}

function getAdminData(token) {
  requireAdmin(token);
  return {
    reservations: rowsAsObjects('Reservations'),
    blocked: rowsAsObjects('BlockedSlots')
  };
}

function updateReservationStatus(token, id, status) {
  requireAdmin(token);
  if (!['pending', 'approved', 'rejected'].includes(status)) throw new Error('INVALID_STATUS');

  const target = sheet('Reservations');
  const values = target.getDataRange().getValues();
  for (let index = 1; index < values.length; index++) {
    if (String(values[index][0]) === String(id)) {
      target.getRange(index + 1, 9).setValue(status);
      target.getRange(index + 1, 11).setValue(new Date());
      return { id, status };
    }
  }
  throw new Error('RESERVATION_NOT_FOUND');
}

function removeReservation(token, id) {
  requireAdmin(token);
  const target = sheet('Reservations');
  const values = target.getDataRange().getValues();
  for (let index = 1; index < values.length; index++) {
    if (String(values[index][0]) === String(id)) {
      target.deleteRow(index + 1);
      return { id };
    }
  }
  throw new Error('RESERVATION_NOT_FOUND');
}

function setBlockedSlot(token, body) {
  requireAdmin(token);
  const date = String(body.date || '').trim();
  const periodId = Number(body.periodId);
  const area = String(body.area || '').trim();
  const blocked = sheet('BlockedSlots');
  const values = blocked.getDataRange().getValues();

  for (let index = 1; index < values.length; index++) {
    if (String(values[index][0]) === date && Number(values[index][1]) === periodId && String(values[index][2]) === area) {
      blocked.deleteRow(index + 1);
      return { blocked: false };
    }
  }

  blocked.appendRow([date, periodId, area, '管理員封鎖', new Date()]);
  return { blocked: true };
}
