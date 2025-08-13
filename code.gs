// ================================================================
// Apps Script backend (secure, token-based session)
// Files expected in project: index.htm, login.html, operador.html, code.gs
// ================================================================

// ------------------------------
// Session management (token-based)
// ------------------------------
const SESSION_PREFIX = 'sess_';
const SESSION_TTL_SECONDS = 21600; // 6 hours (max CacheService window varies)

function getScriptCache_() {
  return CacheService.getScriptCache();
}

function getScriptProps_() {
  return PropertiesService.getScriptProperties();
}

function createSession_(loja, status, regional) {
  const token = Utilities.getUuid();
  const payload = JSON.stringify({ loja: String(loja), status: String(status), regional: String(regional), createdAt: new Date().toISOString() });
  const key = SESSION_PREFIX + token;
  // Persist to cache and script properties (fallback when cache expires)
  try { getScriptCache_().put(key, payload, SESSION_TTL_SECONDS); } catch (e) {}
  try { getScriptProps_().setProperty(key, payload); } catch (e) {}
  return token;
}

function getSession_(token) {
  if (!token) return null;
  const key = SESSION_PREFIX + String(token);
  try {
    const cached = getScriptCache_().get(key);
    if (cached) {
      const sess = JSON.parse(cached);
      if (isSessionExpired_(sess)) { destroySession_(token); return null; }
      return sess;
    }
  } catch (e) {}
  try {
    const prop = getScriptProps_().getProperty(key);
    if (prop) {
      const sess = JSON.parse(prop);
      if (isSessionExpired_(sess)) { destroySession_(token); return null; }
      // Refresh cache for faster subsequent reads
      try { getScriptCache_().put(key, prop, SESSION_TTL_SECONDS); } catch (e) {}
      return sess;
    }
  } catch (e) {}
  return null;
}

function destroySession_(token) {
  if (!token) return;
  const key = SESSION_PREFIX + String(token);
  try { getScriptCache_().remove(key); } catch (e) {}
  try { getScriptProps_().deleteProperty(key); } catch (e) {}
}

function requireSession_(token) {
  const sess = getSession_(token);
  if (!sess) throw new Error('Sessão inválida ou expirada. Faça login novamente.');
  return sess; // { loja, status, regional }
}

function isAdminSession_(sess) {
  return (sess && String(sess.status).toLowerCase() === 'admin');
}

function isSessionExpired_(sess) {
  try {
    if (!sess || !sess.createdAt) return false; // fallback: no expiry
    const created = new Date(sess.createdAt).getTime();
    const now = Date.now();
    // Add a modest absolute TTL safeguard (e.g., 24h) in case cache TTL is missed
    const ABS_TTL_MS = 24 * 60 * 60 * 1000;
    return (now - created) > ABS_TTL_MS;
  } catch (e) {
    return false;
  }
}

// ------------------------------
// HTTP entrypoints
// ------------------------------
function getTemplate_(names) {
  for (var i = 0; i < names.length; i++) {
    try {
      return HtmlService.createTemplateFromFile(names[i]);
    } catch (e) {}
  }
  throw new Error('Template não encontrado: ' + names.join(', '));
}

function doGet(e) {
  const pageParam = (e && e.parameters && e.parameters.page) ? String(Array.isArray(e.parameters.page) ? e.parameters.page[0] : e.parameters.page) : 'index';
  const sid = (e && e.parameters && e.parameters.sid) ? String(Array.isArray(e.parameters.sid) ? e.parameters.sid[0] : e.parameters.sid) : '';

  if (pageParam === 'login') {
    return getTemplate_(['login.html','login']).evaluate()
      .setTitle('Login - Sistema de Controle de Sacolas')
      .setSandboxMode(HtmlService.SandboxMode.IFRAME);
  }

  // Require a valid session for any page other than login
  const session = getSession_(sid);
  if (!session) {
    return getTemplate_(['login.html','login']).evaluate()
      .setTitle('Login - Sistema de Controle de Sacolas')
      .setSandboxMode(HtmlService.SandboxMode.IFRAME);
  }

  if (pageParam === 'operador') {
    const t = getTemplate_(['operador.html','operador']);
    t.sid = sid;
    t.user = session;
    return t.evaluate()
      .setTitle('Gerenciamento de Operadores')
      .setSandboxMode(HtmlService.SandboxMode.IFRAME);
  }

  // default: index
  const t = getTemplate_(['index.htm','index']);
  t.sid = sid;
  t.user = session;
  return t.evaluate()
    .setTitle('Sistema de Controle de Sacolas')
    .setSandboxMode(HtmlService.SandboxMode.IFRAME);
}

function doPost(e) {
  // Keep for future API-style endpoints if needed
  return ContentService.createTextOutput(JSON.stringify({ ok: true }))
    .setMimeType(ContentService.MimeType.JSON);
}

// ------------------------------
// Auth: login/logout
// ------------------------------
function validateLogin_(loja, senha) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('LoginSacola');
  if (!sheet) throw new Error("Planilha 'LoginSacola' não encontrada.");
  const data = sheet.getDataRange().getValues();
  const lojaStr = String(loja).trim();
  const senhaStr = String(senha).trim();
  for (let i = 1; i < data.length; i++) {
    const rowLoja = String(data[i][0]).trim();
    const rowSenha = String(data[i][1]).trim();
    if (lojaStr === rowLoja && senhaStr === rowSenha) {
      return { success: true, loja: rowLoja, status: String(data[i][2] || '').trim(), regional: String(data[i][3] || '').trim() };
    }
  }
  return { success: false };
}

function processLogin(loja, senha) {
  try {
    const res = validateLogin_(loja, senha);
    if (!res.success) return { success: false, message: 'Login ou senha inválidos!' };
    const token = createSession_(res.loja, res.status, res.regional);
    const url = ScriptApp.getService().getUrl() + '?sid=' + encodeURIComponent(token);
    return { success: true, url: url, token: token };
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function logout(token) {
  try {
    destroySession_(token);
    return { success: true, url: ScriptApp.getService().getUrl() + '?page=login' };
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function getUserSessionByToken(token) {
  const sess = getSession_(token);
  if (!sess) return null;
  return { loja: sess.loja, status: sess.status, regional: sess.regional };
}

// ------------------------------
// Utils
// ------------------------------
function formatDateToBR(date) {
  if (date instanceof Date && !isNaN(date)) {
    return Utilities.formatDate(date, 'GMT-3', 'dd/MM/yyyy');
  }
  if (typeof date === 'string') {
    // Accepts yyyy-mm-dd or dd/mm/yyyy
    if (date.indexOf('-') > -1) {
      const parts = date.split('-');
      if (parts.length === 3) return parts[2] + '/' + parts[1] + '/' + parts[0];
    }
    return date;
  }
  return '';
}

function generateNewIdsc() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Controle Sacola');
    if (!sheet) throw new Error("Planilha 'Controle Sacola' não encontrada");
    const existing = new Set(sheet.getRange('A2:A').getValues().flat().filter(String).map(s => String(s).trim().toLowerCase()));
    let idsc;
    do { idsc = Math.random().toString(36).substring(2, 10); } while (existing.has(idsc));
    return idsc;
  } catch (e) {
    return 'err' + new Date().getTime().toString(36);
  }
}

// ------------------------------
// Lojas
// ------------------------------
function getLojas(token) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('LoginSacola');
    if (!sheet) return [];
    if (isAdminSession_(sess)) {
      const data = sheet.getDataRange().getValues();
      const lojas = data.slice(1).map(r => r[0]).filter(Boolean);
      return Array.from(new Set(lojas)).sort();
    }
    return [sess.loja];
  } catch (e) {
    return [];
  }
}

// ------------------------------
// Operadores
// ------------------------------
function getOperadores(token) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Operador');
    if (!sheet) return [];
    const data = sheet.getDataRange().getValues();
    let filtered;
    if (isAdminSession_(sess)) {
      filtered = data.slice(1).filter(r => String(r[3]).trim() === 'Ativo');
    } else {
      filtered = data.slice(1).filter(r => String(r[1]).trim() === sess.loja && String(r[3]).trim() === 'Ativo');
    }
    const nomes = filtered.map(r => String(r[2]).trim()).filter(Boolean);
    return Array.from(new Set(nomes)).sort();
  } catch (e) {
    return [];
  }
}

function getOperadoresData(token) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Operador');
    if (!sheet) return [];
    const data = sheet.getDataRange().getValues();
    if (isAdminSession_(sess)) return data;
    const header = data[0];
    const filtered = data.slice(1).filter(r => String(r[1]).trim() === sess.loja);
    return [header].concat(filtered);
  } catch (e) {
    return [];
  }
}

function addOperador(token, data) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Operador');
    if (!sheet) throw new Error("Planilha 'Operador' não encontrada");
    const idColumn = sheet.getRange('A2:A').getValues().filter(String).flat().map(Number);
    const lastId = idColumn.length > 0 ? Math.max.apply(null, idColumn) : 0;
    const newId = lastId + 1;

    const loja = String(data[0]).trim();
    if (!isAdminSession_(sess) && loja !== sess.loja) {
      throw new Error('Sem permissão para adicionar operador em outra loja.');
    }

    const rowData = [newId, data[0], data[1], data[2]]; // [ID, LOJA, NOME, STATUS]
    sheet.appendRow(rowData);
    return { success: true, newId: newId };
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function updateOperador(token, id, newData) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Operador');
    if (!sheet) throw new Error("Planilha 'Operador' não encontrada");
    const values = sheet.getDataRange().getValues();

    for (let i = 1; i < values.length; i++) {
      if (String(values[i][0]) === String(id)) {
        const lojaRegistro = String(values[i][1]).trim();
        if (!isAdminSession_(sess) && lojaRegistro !== sess.loja) {
          throw new Error('Sem permissão para editar operador de outra loja.');
        }
        const rowIndex = i + 1;
        sheet.getRange(rowIndex, 2, 1, newData.length).setValues([newData]);
        return { success: true };
      }
    }
    throw new Error('Operador não encontrado.');
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function deleteOperador(token, id) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Operador');
    if (!sheet) throw new Error("Planilha 'Operador' não encontrada");
    const values = sheet.getDataRange().getValues();

    for (let i = 1; i < values.length; i++) {
      if (String(values[i][0]) === String(id)) {
        const lojaRegistro = String(values[i][1]).trim();
        if (!isAdminSession_(sess) && lojaRegistro !== sess.loja) {
          throw new Error('Sem permissão para excluir operador de outra loja.');
        }
        sheet.deleteRow(i + 1);
        return { success: true };
      }
    }
    throw new Error('Operador não encontrado.');
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

// ------------------------------
// Sacolas
// ------------------------------
function getSacolasData(token) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Controle Sacola');
    if (!sheet) throw new Error("Planilha 'Controle Sacola' não encontrada");

    const data = sheet.getDataRange().getValues();
    let filtered;
    if (isAdminSession_(sess)) {
      filtered = data.slice(1);
    } else {
      filtered = data.slice(1).filter(row => String(row[2]).trim() === sess.loja);
    }

    return filtered.map(row => [
      row[0] || '',
      row[1] ? (row[1] instanceof Date ? formatDateToBR(row[1]) : String(row[1])) : '',
      row[2] || '',
      row[3] || '',
      Number(row[4]) || 0,
      Number(row[5]) || 0,
      Number(row[6]) || 0,
      Number(row[7]) || 0,
      Number(row[8]) || 0,
      Number(row[9]) || 0,
      Number(row[10]) || 0,
      Number(row[11]) || 0,
      row[12] || ''
    ]);
  } catch (e) {
    return [];
  }
}

function addSacola(token, data) {
  try {
    const sess = requireSession_(token);
    if (!Array.isArray(data) || data.length < 13) throw new Error('Dados inválidos.');

    const lojaDados = String(data[2]).trim();
    if (!isAdminSession_(sess) && lojaDados !== sess.loja) {
      throw new Error('Sem permissão para adicionar registro de outra loja.');
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Controle Sacola');
    if (!sheet) throw new Error("Planilha 'Controle Sacola' não encontrada");

    let idsc = String(data[0]).trim();
    if (!idsc || !verificaIDSCUnicoGlobal_(sheet, idsc)) {
      idsc = generateNewIdsc();
      data[0] = idsc;
    }
    data[1] = formatDateToBR(data[1]);
    sheet.appendRow(data);
    SpreadsheetApp.flush();

    return { success: true, message: 'Registro adicionado com sucesso!', idsc: idsc };
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function updateSacola(token, data) {
  try {
    const sess = requireSession_(token);
    if (!Array.isArray(data) || data.length < 13) throw new Error('Dados inválidos.');

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Controle Sacola');
    if (!sheet) throw new Error("Planilha 'Controle Sacola' não encontrada");

    const idsc = String(data[0]).trim();
    if (!idsc) throw new Error('IDSC é obrigatório.');

    const values = sheet.getDataRange().getValues();
    let rowIndex = -1;
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][0]).trim() === idsc) { rowIndex = i + 1; break; }
    }
    if (rowIndex === -1) throw new Error('Registro não encontrado.');

    const lojaRegistro = String(values[rowIndex - 1][2]).trim();
    if (!isAdminSession_(sess) && lojaRegistro !== sess.loja) {
      throw new Error('Sem permissão para editar registro de outra loja.');
    }

    data[1] = formatDateToBR(data[1]);
    sheet.getRange(rowIndex, 1, 1, data.length).setValues([data]);
    SpreadsheetApp.flush();

    return { success: true, message: 'Registro atualizado com sucesso!' };
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function deleteSacola(token, idsc) {
  try {
    const sess = requireSession_(token);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Controle Sacola');
    if (!sheet) throw new Error("Planilha 'Controle Sacola' não encontrada");

    const values = sheet.getDataRange().getValues();
    let rowIndex = -1;
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][0]).trim() === String(idsc).trim()) { rowIndex = i + 1; break; }
    }
    if (rowIndex === -1) throw new Error('Registro não encontrado.');

    const lojaRegistro = String(values[rowIndex - 1][2]).trim();
    if (!isAdminSession_(sess) && lojaRegistro !== sess.loja) {
      throw new Error('Sem permissão para excluir registro de outra loja.');
    }

    sheet.deleteRow(rowIndex);
    SpreadsheetApp.flush();

    return { success: true, message: 'Registro excluído com sucesso!' };
  } catch (e) {
    return { success: false, message: e.toString() };
  }
}

function verificaIDSCUnicoGlobal_(sheet, idsc) {
  const ids = sheet.getRange('A2:A').getValues().flat();
  const idLower = String(idsc).trim().toLowerCase();
  return !ids.some(x => String(x).trim().toLowerCase() === idLower);
}