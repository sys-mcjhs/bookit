/**
 * 未來製造所線上預約系統 — Google Apps Script 後端
 *
 * 架構：
 *   GitHub Pages 上的 index.html  --fetch POST(JSON)-->  Apps Script Web App（本檔）
 *   Apps Script  --SpreadsheetApp-->  Google 試算表（資料庫）
 *
 * 也可以把 index.html 一起放進 Apps Script 專案，doGet() 會直接回傳頁面，
 * 前端會自動改用 google.script.run 呼叫 api()。
 *
 * 部署前必做（見 README.md）：
 *   1. 在 Apps Script 編輯器執行 setup()，建立試算表工作表。
 *   2. 執行 setAdminPassword('你的管理密碼')，密碼只以 SHA-256 雜湊存入
 *      「指令碼屬性」ADMIN_PASSWORD_HASH，不會出現在程式碼或 GitHub。
 *   3. 部署 > 新增部署作業 > 網頁應用程式
 *      執行身分：我；存取權：所有人。把 /exec 網址填回 index.html 的 API_URL。
 *
 * 指令碼屬性（PropertiesService.getScriptProperties）：
 *   SPREADSHEET_ID       資料試算表 ID（setup 會自動寫入；綁定試算表時可不填）
 *   ADMIN_PASSWORD_HASH  管理密碼雜湊（setAdminPassword 寫入）
 *   SESSION_SECRET       管理登入 token 簽章密鑰（setup 自動產生）
 */

var TZ = 'Asia/Taipei';

var AREAS = [
  { id: 'xinsheng', name: '心生區',     capacity: 4,  unit: '人' },
  { id: 'bar',      name: '吧檯聊聊區', capacity: 4,  unit: '人' },
  { id: 'muyu',     name: '木育區',     capacity: 4,  unit: '人' },
  { id: 'meditation', name: '冥想區',   capacity: 1,  unit: '組' },
  { id: 'sofa',     name: '沙發交流區', capacity: 8,  unit: '人' },
  { id: 'whole',    name: '全區',       capacity: 26, unit: '人', needsReview: true }
];

var PERIODS = [
  { id: 'morning', label: '早自習', time: '07:45–08:20' },
  { id: 'p1', label: '第1節', time: '08:35–09:20' },
  { id: 'p2', label: '第2節', time: '09:30–10:15' },
  { id: 'p3', label: '第3節', time: '10:25–11:10' },
  { id: 'p4', label: '第4節', time: '11:20–12:05' },
  { id: 'lunch', label: '午休', time: '12:35–13:05' },
  { id: 'p5', label: '第5節', time: '13:15–14:00' },
  { id: 'p6', label: '第6節', time: '14:10–14:55' },
  { id: 'p7', label: '第7節', time: '15:15–16:00' },
  { id: 'p8', label: '第8節', time: '16:10–16:55' }
];

var PURPOSES = ['親師交流', '教師共備', '領域會議', '跨域討論', '研習成長', '教師會'];

var SHEETS = {
  bookings: {
    name: 'Bookings',
    headers: ['id', 'groupId', 'createdAt', 'date', 'periodId', 'periodLabel',
      'areaId', 'areaName', 'headcount', 'purpose', 'name', 'email', 'note',
      'status', 'cancelCodeHash']
  },
  blocks: {
    name: 'Blocks',
    headers: ['id', 'createdAt', 'date', 'periodId', 'areaId', 'reason']
  },
  redemptions: {
    name: 'Redemptions',
    headers: ['id', 'createdAt', 'email', 'points', 'item']
  }
};

var ACTIVE_STATUSES = ['confirmed', 'pending'];

/* ================= 入口 ================= */

/** 直接開啟 Web App 網址時回傳 index.html；帶 ?action= 時回傳 JSON。 */
function doGet(e) {
  if (e && e.parameter && e.parameter.action) {
    return jsonOut_(handle_(e.parameter.action, e.parameter));
  }
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('未來製造所線上預約系統')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * GitHub Pages 前端用 fetch POST 呼叫這裡。
 * 前端必須用 Content-Type: text/plain 送 JSON 字串，避免 CORS preflight。
 */
function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) {}
  return jsonOut_(handle_(body.action, body.payload || {}));
}

/** index.html 放在 Apps Script 專案內時，前端用 google.script.run 呼叫這裡。 */
function api(action, payload) {
  return handle_(action, payload || {});
}

function handle_(action, p) {
  try {
    switch (action) {
      case 'config':        return ok_({ areas: AREAS, periods: PERIODS, purposes: PURPOSES });
      case 'overview':      return ok_(overview_(p.date));
      case 'createBooking': return ok_(createBooking_(p));
      case 'lookup':        return ok_(lookup_(p.email, p.cancelCode));
      case 'cancel':        return ok_(cancel_(p.email, p.cancelCode));
      case 'adminLogin':    return ok_(adminLogin_(p.password));
      case 'adminList':     requireAdmin_(p.token); return ok_(adminList_());
      case 'adminReview':   requireAdmin_(p.token); return ok_(adminReview_(p.groupId, p.approve));
      case 'adminCancel':   requireAdmin_(p.token); return ok_(adminCancel_(p.groupId));
      case 'adminBlock':    requireAdmin_(p.token); return ok_(adminBlock_(p));
      case 'adminUnblock':  requireAdmin_(p.token); return ok_(adminUnblock_(p.id));
      case 'adminRedeem':   requireAdmin_(p.token); return ok_(adminRedeem_(p.email));
      default:              return fail_('未知 action：' + action);
    }
  } catch (err) {
    return fail_(String(err && err.message || err));
  }
}

function ok_(data)   { return { ok: true, data: data }; }
function fail_(msg)  { return { ok: false, error: msg }; }
function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ================= 初始化與管理密碼 ================= */

/** 第一次部署時在編輯器手動執行一次：建工作表、產生 SESSION_SECRET。 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var ss = getSpreadsheet_();
  props.setProperty('SPREADSHEET_ID', ss.getId());
  Object.keys(SHEETS).forEach(function (key) { getSheet_(key); });
  if (!props.getProperty('SESSION_SECRET')) {
    props.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }
  Logger.log('setup 完成，試算表：' + ss.getUrl());
  Logger.log('下一步：執行 setAdminPassword(\'你的管理密碼\')');
}

/**
 * 設定管理密碼。只把雜湊存進指令碼屬性，明文不落檔、不進 GitHub。
 * 在編輯器改掉下面呼叫的參數執行一次後，記得把參數改回空字串再存檔。
 */
function setAdminPassword(password) {
  if (!password || String(password).length < 8) {
    throw new Error('密碼至少 8 個字元。用法：setAdminPassword(\'你的管理密碼\')');
  }
  PropertiesService.getScriptProperties()
    .setProperty('ADMIN_PASSWORD_HASH', sha256Hex_('future-maker:' + password));
  Logger.log('管理密碼已寫入指令碼屬性 ADMIN_PASSWORD_HASH（雜湊）。');
}

function adminLogin_(password) {
  var stored = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD_HASH');
  if (!stored) throw new Error('尚未設定管理密碼，請先在 Apps Script 執行 setAdminPassword()。');
  if (sha256Hex_('future-maker:' + String(password || '')) !== stored) {
    throw new Error('管理密碼錯誤。');
  }
  var exp = Date.now() + 8 * 60 * 60 * 1000; // token 有效 8 小時
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify({ exp: exp }));
  return { token: payload + '.' + sign_(payload), expiresAt: exp };
}

function requireAdmin_(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 2 || sign_(parts[0]) !== parts[1]) throw new Error('管理登入已失效，請重新登入。');
  var payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  if (!payload.exp || payload.exp < Date.now()) throw new Error('管理登入已過期，請重新登入。');
}

function sign_(text) {
  var secret = PropertiesService.getScriptProperties().getProperty('SESSION_SECRET');
  if (!secret) throw new Error('尚未執行 setup()。');
  var raw = Utilities.computeHmacSha256Signature(text, secret);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function sha256Hex_(text) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

/* ================= 試算表存取 ================= */

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  var active = SpreadsheetApp.getActiveSpreadsheet(); // 綁定試算表的專案
  if (active) return active;
  return SpreadsheetApp.create('未來製造所預約資料');
}

function getSheet_(key) {
  var def = SHEETS[key];
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(def.name);
  if (!sheet) sheet = ss.insertSheet(def.name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readRows_(key) {
  var def = SHEETS[key];
  var values = getSheet_(key).getDataRange().getValues();
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var obj = { _row: r + 1 };
    def.headers.forEach(function (h, c) { obj[h] = values[r][c]; });
    rows.push(obj);
  }
  return rows;
}

function appendRow_(key, obj) {
  var def = SHEETS[key];
  getSheet_(key).appendRow(def.headers.map(function (h) {
    return obj[h] === undefined ? '' : obj[h];
  }));
}

function updateCell_(key, rowNumber, header, value) {
  var col = SHEETS[key].headers.indexOf(header) + 1;
  getSheet_(key).getRange(rowNumber, col).setValue(value);
}

function deleteRowById_(key, id) {
  var rows = readRows_(key);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].id) === String(id)) {
      getSheet_(key).deleteRow(rows[i]._row);
      return true;
    }
  }
  return false;
}

/* ================= 日期工具 ================= */

function todayStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function parseDate_(dateStr) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) throw new Error('日期格式錯誤，需為 yyyy-MM-dd。');
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function sheetDateStr_(value) {
  return value instanceof Date
    ? Utilities.formatDate(value, TZ, 'yyyy-MM-dd')
    : String(value || '');
}

function isWeekend_(dateStr) {
  var day = parseDate_(dateStr).getDay();
  return day === 0 || day === 6;
}

function validateBookableDate_(dateStr) {
  parseDate_(dateStr);
  var today = todayStr_();
  var limit = Utilities.formatDate(new Date(Date.now() + 30 * 86400000), TZ, 'yyyy-MM-dd');
  if (dateStr < today) throw new Error('不能預約過去的日期。');
  if (dateStr > limit) throw new Error('僅開放使用日前 30 天內登記。');
  if (isWeekend_(dateStr)) throw new Error('週六、週日不開放。');
}

function areaById_(id) {
  for (var i = 0; i < AREAS.length; i++) if (AREAS[i].id === id) return AREAS[i];
  throw new Error('未知區域：' + id);
}

function periodById_(id) {
  for (var i = 0; i < PERIODS.length; i++) if (PERIODS[i].id === id) return PERIODS[i];
  throw new Error('未知節次：' + id);
}

function normEmail_(email) {
  var e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Email 格式錯誤。');
  return e;
}

/* ================= 預約總覽 ================= */

/**
 * 回傳某日「節次 × 區域」格線。只給人數與狀態，不含預約者姓名。
 * status: available（綠）/ partial（黃）/ full（紅）/ blocked（灰）
 */
function overview_(dateStr) {
  var date = dateStr || todayStr_();
  parseDate_(date);
  var bookings = readRows_('bookings').filter(function (b) {
    return sheetDateStr_(b.date) === date && ACTIVE_STATUSES.indexOf(String(b.status)) >= 0;
  });
  var blocks = readRows_('blocks').filter(function (b) { return sheetDateStr_(b.date) === date; });
  var closed = isWeekend_(date);

  var grid = PERIODS.map(function (period) {
    var cells = {};
    var wholeBooked = bookings.some(function (b) {
      return b.periodId === period.id && b.areaId === 'whole';
    });
    AREAS.forEach(function (area) {
      var booked = bookings
        .filter(function (b) { return b.periodId === period.id && b.areaId === area.id; })
        .reduce(function (sum, b) { return sum + Number(b.headcount || 0); }, 0);
      var blocked = closed || blocks.some(function (bl) {
        return bl.periodId === period.id && (!bl.areaId || bl.areaId === area.id);
      });
      var status;
      if (blocked) status = 'blocked';
      else if (area.id !== 'whole' && wholeBooked) status = 'full';
      else if (booked >= area.capacity) status = 'full';
      else if (booked > 0) status = 'partial';
      else status = 'available';
      cells[area.id] = { booked: booked, capacity: area.capacity, status: status };
    });
    return { periodId: period.id, cells: cells };
  });

  return { date: date, closed: closed, areas: AREAS, periods: PERIODS, grid: grid };
}

/* ================= 建立 / 查詢 / 取消預約 ================= */

function createBooking_(p) {
  validateBookableDate_(p.date);
  var area = areaById_(p.areaId);
  var email = normEmail_(p.email);
  var name = String(p.name || '').trim();
  if (!name) throw new Error('請填姓名。');
  if (PURPOSES.indexOf(p.purpose) < 0) throw new Error('請選擇使用用途。');
  var note = String(p.note || '').trim();
  if (area.needsReview && !note) throw new Error('全區預約須備註事由，經輔導室審核。');
  var headcount = Number(p.headcount);
  if (!headcount || headcount < 1 || headcount > area.capacity) {
    throw new Error(area.name + '人數須為 1–' + area.capacity + ' ' + area.unit + '。');
  }
  var periodIds = Array.isArray(p.periodIds) ? p.periodIds : [];
  if (!periodIds.length) throw new Error('請至少選擇一個節次。');
  periodIds.forEach(periodById_);

  // 用 LockService 避免兩人同時送出、一起超過容量上限。
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    periodIds.forEach(function (periodId) {
      assertSlotFree_(p.date, periodId, area, headcount);
    });
    var groupId = Utilities.getUuid();
    var cancelCode = makeCancelCode_();
    var status = area.needsReview ? 'pending' : 'confirmed';
    var now = new Date().toISOString();
    periodIds.forEach(function (periodId) {
      var period = periodById_(periodId);
      appendRow_('bookings', {
        id: Utilities.getUuid(), groupId: groupId, createdAt: now,
        date: p.date, periodId: periodId, periodLabel: period.label + ' ' + period.time,
        areaId: area.id, areaName: area.name, headcount: headcount,
        purpose: p.purpose, name: name, email: email, note: note,
        status: status, cancelCodeHash: sha256Hex_('cancel:' + email + ':' + cancelCode)
      });
    });
    return {
      groupId: groupId, status: status, cancelCode: cancelCode,
      message: status === 'pending'
        ? '全區申請已送出，待輔導室審核。請保存取消代碼。'
        : '預約成立。請保存取消代碼，取消時需要 Email + 代碼。'
    };
  } finally {
    lock.releaseLock();
  }
}

function assertSlotFree_(date, periodId, area, headcount) {
  var period = periodById_(periodId);
  var blocks = readRows_('blocks');
  var blocked = blocks.some(function (bl) {
    return sheetDateStr_(bl.date) === date && bl.periodId === periodId &&
      (!bl.areaId || bl.areaId === area.id);
  });
  if (blocked) throw new Error(period.label + ' ' + area.name + ' 已封鎖，無法預約。');

  var sameSlot = readRows_('bookings').filter(function (b) {
    return sheetDateStr_(b.date) === date && b.periodId === periodId &&
      ACTIVE_STATUSES.indexOf(String(b.status)) >= 0;
  });
  if (area.id === 'whole' && sameSlot.length) {
    throw new Error(period.label + ' 已有其他預約，無法申請全區。');
  }
  if (area.id !== 'whole' && sameSlot.some(function (b) { return b.areaId === 'whole'; })) {
    throw new Error(period.label + ' 全區已被申請，該節無法預約分區。');
  }
  var booked = sameSlot
    .filter(function (b) { return b.areaId === area.id; })
    .reduce(function (sum, b) { return sum + Number(b.headcount || 0); }, 0);
  if (booked + headcount > area.capacity) {
    throw new Error(period.label + ' ' + area.name + ' 剩餘 ' +
      Math.max(0, area.capacity - booked) + ' ' + area.unit + '，人數超過上限。');
  }
}

function makeCancelCode_() {
  var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var code = '';
  for (var i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
  return code;
}

function findByEmailCode_(email, cancelCode) {
  var e = normEmail_(email);
  var hash = sha256Hex_('cancel:' + e + ':' + String(cancelCode || '').trim().toUpperCase());
  return readRows_('bookings').filter(function (b) {
    return String(b.email) === e && String(b.cancelCodeHash) === hash &&
      ACTIVE_STATUSES.indexOf(String(b.status)) >= 0;
  });
}

function publicBooking_(b) {
  return {
    groupId: b.groupId, date: sheetDateStr_(b.date), periodId: b.periodId,
    periodLabel: b.periodLabel, areaId: b.areaId, areaName: b.areaName,
    headcount: Number(b.headcount), purpose: b.purpose, name: b.name,
    email: b.email, note: b.note, status: b.status, createdAt: String(b.createdAt)
  };
}

function lookup_(email, cancelCode) {
  var rows = findByEmailCode_(email, cancelCode);
  if (!rows.length) throw new Error('查無預約，請確認 Email 與取消代碼。');
  return { bookings: rows.map(publicBooking_), points: pointsFor_(normEmail_(email)) };
}

function cancel_(email, cancelCode) {
  var rows = findByEmailCode_(email, cancelCode);
  if (!rows.length) throw new Error('查無預約，請確認 Email 與取消代碼。');
  rows.forEach(function (b) { updateCell_('bookings', b._row, 'status', 'cancelled'); });
  return { cancelled: rows.length };
}

/** 集點：每組已成立預約 1 點，扣掉已兌換（每次 10 點）。 */
function pointsFor_(email) {
  var groups = {};
  readRows_('bookings').forEach(function (b) {
    if (String(b.email) === email && String(b.status) === 'confirmed') groups[b.groupId] = true;
  });
  var redeemed = readRows_('redemptions')
    .filter(function (r) { return String(r.email) === email; })
    .reduce(function (sum, r) { return sum + Number(r.points || 0); }, 0);
  return Object.keys(groups).length - redeemed;
}

/* ================= 管理後台 ================= */

function adminList_() {
  var bookings = readRows_('bookings')
    .filter(function (b) { return String(b.status) !== 'cancelled'; })
    .map(publicBooking_)
    .sort(function (a, b) { return (a.date + a.periodId).localeCompare(b.date + b.periodId); });
  var blocks = readRows_('blocks').map(function (bl) {
    return { id: bl.id, date: sheetDateStr_(bl.date), periodId: bl.periodId,
             areaId: bl.areaId || '', reason: bl.reason || '' };
  });
  var emails = {};
  bookings.forEach(function (b) { emails[b.email] = true; });
  var points = Object.keys(emails).map(function (email) {
    return { email: email, points: pointsFor_(email) };
  }).filter(function (x) { return x.points > 0; });
  return { bookings: bookings, blocks: blocks, points: points,
           areas: AREAS, periods: PERIODS };
}

function setGroupStatus_(groupId, status) {
  var changed = 0;
  readRows_('bookings').forEach(function (b) {
    if (String(b.groupId) === String(groupId) &&
        ACTIVE_STATUSES.indexOf(String(b.status)) >= 0) {
      updateCell_('bookings', b._row, 'status', status);
      changed++;
    }
  });
  if (!changed) throw new Error('找不到這筆預約，或狀態已變更。');
  return { changed: changed, status: status };
}

function adminReview_(groupId, approve) {
  return setGroupStatus_(groupId, approve ? 'confirmed' : 'rejected');
}

function adminCancel_(groupId) {
  return setGroupStatus_(groupId, 'cancelled');
}

function adminBlock_(p) {
  parseDate_(p.date);
  periodById_(p.periodId);
  if (p.areaId) areaById_(p.areaId); // areaId 空字串 = 全部區域
  var id = Utilities.getUuid();
  appendRow_('blocks', {
    id: id, createdAt: new Date().toISOString(), date: p.date,
    periodId: p.periodId, areaId: p.areaId || '', reason: String(p.reason || '')
  });
  return { id: id };
}

function adminUnblock_(id) {
  if (!deleteRowById_('blocks', id)) throw new Error('找不到這個封鎖時段。');
  return { deleted: true };
}

function adminRedeem_(email) {
  var e = normEmail_(email);
  if (pointsFor_(e) < 10) throw new Error(e + ' 目前點數不足 10 點，無法兌換。');
  appendRow_('redemptions', {
    id: Utilities.getUuid(), createdAt: new Date().toISOString(),
    email: e, points: 10, item: '咖啡包'
  });
  return { email: e, pointsLeft: pointsFor_(e) };
}
