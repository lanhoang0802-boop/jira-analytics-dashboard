/**
 * All-in-One Jira Analytics Dashboard | Google Apps Script Backend
 *
 * Fetches & merges:
 *  - Main Tasks (IPG / Assignment / non-subtasks) -> Main_Tasks tab
 *  - Sub-tasks (IN-* / Jira sub-tasks) -> Sub_Tasks tab
 *  - Full changelog history -> Jira_History tab
 *  - All Jira fields dictionary -> Jira_Field_Catalog tab
 *  - Sync metadata & stats -> Sync_Meta tab
 */

const DEFAULTS = {
  JIRA_BASE_URL: 'https://kolbiss.jira.com',
  DEFAULT_DAYS: 7,
  MAX_ISSUES_PER_SYNC: 2000,
  PAGE_SIZE: 50,
  MAX_CELL_CHARS: 48000,
  EXECUTION_BUDGET_MS: 300000,
};

const TABS = {
  MAIN: 'Main_Tasks',
  SUB: 'Sub_Tasks',
  HISTORY: 'Jira_History',
  FIELDS: 'Jira_Field_Catalog',
  META: 'Sync_Meta',
};

const MAIN_HEADERS = [
  'Key', 'Project', 'Issue Type', 'Summary', 'Status', 'Priority',
  'Client TAG', 'Client', 'Company', 'Linked Sub-tasks', 'Subtask Count',
  'Created', 'Updated', 'Resolved', 'Deadline Post-production',
  'Assessment point', 'Labels', 'History Count', 'All Fields JSON', 'Synced_At',
];

const SUB_HEADERS = [
  'Key', 'Project', 'Issue Type', 'Linked Main Task(s)', 'Parent Key',
  'Summary', 'Status', 'Priority', 'Assignee', 'Responsible Operator',
  'Team', 'Participants', 'Reporter', 'Client TAG', 'Output Photos',
  'Created', 'First In Progress At', 'First Closed / QC At',
  'Updated', 'Resolved', 'Work Speed (Sec)', 'Shift (ICT)',
  'Assessment point', 'Labels', 'History Count', 'All Fields JSON', 'Synced_At',
];

const HISTORY_HEADERS = [
  'Issue Key', 'Task Role', 'Project', 'Linked Main / Parent',
  'Changed At', 'Author', 'Field', 'From', 'To', 'History ID',
];

const FIELD_HEADERS = ['Field ID', 'Field Name', 'Custom', 'Schema Type'];

const META_HEADERS = [
  'Synced At', 'JQL', 'Main Tasks', 'Sub-tasks',
  'History Rows', 'Fields Cataloged', 'Duration Sec', 'Status',
];

function setupScriptProperties() {
  const props = PropertiesService.getScriptProperties();
  props.setProperties({
    JIRA_BASE_URL: DEFAULTS.JIRA_BASE_URL,
    JIRA_EMAIL: 'lanhoang0802@gmail.com',
    JIRA_API_TOKEN: 'PASTE_YOUR_JIRA_API_TOKEN_HERE',
    SPREADSHEET_ID: '1Sq-91NKjSW631rRHQDiIanVPLiRbMCmIz37HaNndnmY',
    APP_PIN: '',
  }, false);
  Logger.log('Script properties initialized.');
}

function testSyncLast7Days() {
  const res = syncJiraToSheet({ days: 7 });
  Logger.log(JSON.stringify(res, null, 2));
  return res;
}

function installHourlySyncTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  for (const t of triggers) {
    if (t.getHandlerFunction() === 'scheduledSyncLast7Days') {
      ScriptApp.deleteTrigger(t);
    }
  }
  ScriptApp.newTrigger('scheduledSyncLast7Days').timeBased().everyHours(1).create();
}

function scheduledSyncLast7Days() {
  syncJiraToSheet({ days: DEFAULTS.DEFAULT_DAYS });
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const props = PropertiesService.getScriptProperties();
    const requiredPin = (props.getProperty('APP_PIN') || '').trim();

    if (requiredPin && (params.pin || '').trim() !== requiredPin) {
      return jsonResponse({
        ok: false,
        error: 'Unauthorized: Invalid or missing APP_PIN.',
        pinRequired: true,
      });
    }

    const action = (params.action || 'read').toLowerCase();

    if (action === 'status') {
      const email = (props.getProperty('JIRA_EMAIL') || '').trim();
      const token = (props.getProperty('JIRA_API_TOKEN') || '').trim();
      return jsonResponse({
        ok: true,
        configured: Boolean(email && token && token !== 'PASTE_YOUR_JIRA_API_TOKEN_HERE'),
        jiraBaseUrl: props.getProperty('JIRA_BASE_URL') || DEFAULTS.JIRA_BASE_URL,
        lastSync: props.getProperty('LAST_SYNC_AT') || null,
        pinRequired: Boolean(requiredPin),
      });
    }

    if (action === 'sync') {
      const days = params.days ? Math.max(1, parseInt(params.days, 10) || DEFAULTS.DEFAULT_DAYS) : DEFAULTS.DEFAULT_DAYS;
      const customJql = (params.jql || '').trim();
      const maxIssues = params.max ? Math.max(1, parseInt(params.max, 10) || DEFAULTS.MAX_ISSUES_PER_SYNC) : DEFAULTS.MAX_ISSUES_PER_SYNC;
      return jsonResponse(syncJiraToSheet({ days, jql: customJql, maxIssues }));
    }

    const includeHistory = params.includeHistory !== '0';
    const data = readAllFromSheet(includeHistory);
    return jsonResponse({
      ok: true,
      lastSync: props.getProperty('LAST_SYNC_AT') || null,
      ...data,
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

function getSpreadsheet() {
  const props = PropertiesService.getScriptProperties();
  const ssId = (props.getProperty('SPREADSHEET_ID') || '').trim();
  return ssId ? SpreadsheetApp.openById(ssId) : SpreadsheetApp.getActiveSpreadsheet();
}

function getOrCreateSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0 && headers && headers.length) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function writeTableSheet(ss, name, headers, rows) {
  const sheet = getOrCreateSheet(ss, name, headers);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.setFrozenRows(1);
  if (rows.length > 0) {
    const chunkSize = 1000;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      sheet.getRange(2 + i, 1, chunk.length, headers.length).setValues(chunk);
    }
  }
  return sheet;
}

function mergeTableSheet(ss, name, headers, incomingRows, keyFn) {
  const sheet = getOrCreateSheet(ss, name, headers);
  const lastRow = sheet.getLastRow();
  const mergedMap = new Map();
  if (lastRow >= 2) {
    const existing = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    for (const row of existing) {
      if (row[0] === '' || row[0] === null) continue;
      mergedMap.set(keyFn(row), row);
    }
  }
  for (const row of incomingRows) {
    mergedMap.set(keyFn(row), row);
  }
  const allRows = Array.from(mergedMap.values());
  writeTableSheet(ss, name, headers, allRows);
  return allRows.length;
}

function syncJiraToSheet(opts) {
  const startMs = Date.now();
  const options = opts || {};
  const days = options.days || DEFAULTS.DEFAULT_DAYS;
  const maxIssues = options.maxIssues || DEFAULTS.MAX_ISSUES_PER_SYNC;
  const jql = options.jql || `updated >= -${days}d ORDER BY updated DESC`;

  const props = PropertiesService.getScriptProperties();
  const baseUrl = (props.getProperty('JIRA_BASE_URL') || DEFAULTS.JIRA_BASE_URL).replace(/\/+$/, '');
  const email = (props.getProperty('JIRA_EMAIL') || '').trim();
  const token = (props.getProperty('JIRA_API_TOKEN') || '').trim();

  if (!email || !token || token === 'PASTE_YOUR_JIRA_API_TOKEN_HERE') {
    throw new Error('Missing JIRA_EMAIL or JIRA_API_TOKEN in Script Properties.');
  }

  const authHeader = 'Basic ' + Utilities.base64Encode(`${email}:${token}`);
  const ss = getSpreadsheet();

  const fieldCatalog = fetchJiraFields(baseUrl, authHeader);
  const fieldMap = {};
  const fieldRows = [];
  for (const f of fieldCatalog) {
    fieldMap[f.id] = f.name;
    fieldRows.push([f.id, f.name, Boolean(f.custom), (f.schema && f.schema.type) ? f.schema.type : '']);
  }
  writeTableSheet(ss, TABS.FIELDS, FIELD_HEADERS, fieldRows);

  const mainRows = [];
  const subRows = [];
  const historyRows = [];
  let nextPageToken = null;
  let truncated = false;
  const syncedAt = new Date().toISOString();

  while (mainRows.length + subRows.length < maxIssues) {
    if (Date.now() - startMs > DEFAULTS.EXECUTION_BUDGET_MS) {
      truncated = true;
      break;
    }
    const payload = {
      jql: jql,
      maxResults: Math.min(DEFAULTS.PAGE_SIZE, maxIssues - (mainRows.length + subRows.length)),
      fields: ['*all'],
      expand: 'changelog',
    };
    if (nextPageToken) payload.nextPageToken = nextPageToken;

    const res = jiraPost(baseUrl + '/rest/api/3/search/jql', authHeader, payload);
    const issues = res.issues || [];
    if (issues.length === 0) break;

    for (const iss of issues) {
      const f = iss.fields || {};
      const key = iss.key || '';
      const projectKey = (f.project && f.project.key) ? f.project.key : (key.split('-')[0] || '');
      const issueType = (f.issuetype && f.issuetype.name) ? f.issuetype.name : '';
      const nativeSub = Boolean(f.issuetype && f.issuetype.subtask);
      const parentKey = (f.parent && f.parent.key) ? f.parent.key : '';
      const isSub = nativeSub || projectKey === 'IN' || issueType.toLowerCase().includes('sub-task') || issueType.toLowerCase().includes('subtask');
      const roleLabel = isSub ? 'Sub-task' : 'Main Task';

      const linkedKeys = [];
      if (Array.isArray(f.subtasks)) {
        f.subtasks.forEach(s => { if (s && s.key && !linkedKeys.includes(s.key)) linkedKeys.push(s.key); });
      }
      if (Array.isArray(f.issuelinks)) {
        f.issuelinks.forEach(l => {
          if (l.outwardIssue && l.outwardIssue.key && l.outwardIssue.key !== key && !linkedKeys.includes(l.outwardIssue.key)) linkedKeys.push(l.outwardIssue.key);
          if (l.inwardIssue && l.inwardIssue.key && l.inwardIssue.key !== key && !linkedKeys.includes(l.inwardIssue.key)) linkedKeys.push(l.inwardIssue.key);
        });
      }

      const allFieldsNamed = {};
      for (const fieldId in f) {
        const val = f[fieldId];
        if (val === null || val === undefined || val === '') continue;
        if (Array.isArray(val) && val.length === 0) continue;
        if (typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length === 0) continue;
        allFieldsNamed[fieldMap[fieldId] || fieldId] = simplifyFieldValue(val);
      }

      let allFieldsJson = JSON.stringify(allFieldsNamed);
      if (allFieldsJson.length > DEFAULTS.MAX_CELL_CHARS) {
        allFieldsJson = allFieldsJson.slice(0, DEFAULTS.MAX_CELL_CHARS - 20) + '...[TRUNCATED]"}';
      }

      const histories = (iss.changelog && Array.isArray(iss.changelog.histories)) ? iss.changelog.histories : [];
      const linkedStr = linkedKeys.join(', ');
      const linkedRef = parentKey || linkedStr;
      let firstInProgressAt = '';
      let firstClosedAt = '';

      for (const h of histories) {
        const author = (h.author && (h.author.displayName || h.author.emailAddress)) || 'System';
        const changedAt = h.created || '';
        const hId = String(h.id || '');
        const items = Array.isArray(h.items) ? h.items : [];
        for (const item of items) {
          if (item.field === 'status') {
            const toSt = String(item.toString || '').toLowerCase();
            if (!firstInProgressAt && (toSt.includes('in progress') || toSt.includes('processing'))) {
              firstInProgressAt = changedAt;
            }
            if (!firstClosedAt && ['closed', 'done', 'resolved', 'quality control 2', 'qc 2', 'for review', 'quality control'].some(k => toSt.includes(k))) {
              firstClosedAt = changedAt;
            }
          }
          historyRows.push([
            key, roleLabel, projectKey, linkedRef, changedAt, author,
            item.field || '',
            truncateCell(item.fromString != null ? String(item.fromString) : ''),
            truncateCell(item.toString != null ? String(item.toString) : ''),
            hId,
          ]);
        }
      }

      const clientTag = getFieldByName(allFieldsNamed, 'Client TAG') || getFieldByName(allFieldsNamed, 'Client');
      const labelsStr = Array.isArray(f.labels) ? f.labels.join(', ') : '';

      if (isSub) {
        const respOp = getFieldByName(allFieldsNamed, 'Responsible Operator ..  ') || getFieldByName(allFieldsNamed, 'Responsible Operator');
        const opName = respOp || ((f.assignee && f.assignee.displayName) || '');
        const teamMatch = opName.match(/^([A-Za-z]+)\s*-\s*/);
        const teamName = teamMatch ? teamMatch[1] : '';
        const participants = getFieldByName(allFieldsNamed, 'Participant');
        const outputPhotos = getFieldByName(allFieldsNamed, 'Output photo') || getFieldByName(allFieldsNamed, 'Output photo[Number]') || getFieldByName(allFieldsNamed, 'RE-Photo-HDR');
        const endTs = firstClosedAt || f.resolutiondate || '';
        const workSpeedSec = calcDurationSec(firstInProgressAt || f.created, endTs);
        const shiftIct = classifyShiftIct(firstInProgressAt || f.created);
        subRows.push([
          key, projectKey, issueType, linkedStr, parentKey,
          f.summary || '',
          (f.status && f.status.name) || '',
          (f.priority && f.priority.name) || '',
          (f.assignee && f.assignee.displayName) || 'Unassigned',
          respOp, teamName, participants,
          (f.reporter && f.reporter.displayName) || '',
          clientTag, outputPhotos,
          f.created || '', firstInProgressAt, firstClosedAt, f.updated || '', f.resolutiondate || '',
          workSpeedSec, shiftIct,
          getFieldByName(allFieldsNamed, 'Assessment point'),
          labelsStr, histories.length, allFieldsJson, syncedAt,
        ]);
      } else {
        mainRows.push([
          key, projectKey, issueType,
          f.summary || '',
          (f.status && f.status.name) || '',
          (f.priority && f.priority.name) || '',
          clientTag, getFieldByName(allFieldsNamed, 'Client'), getFieldByName(allFieldsNamed, 'Company'),
          linkedStr, linkedKeys.length,
          f.created || '', f.updated || '', f.resolutiondate || '',
          getFieldByName(allFieldsNamed, 'Deadline, Post-production') || f.duedate || '',
          getFieldByName(allFieldsNamed, 'Assessment point'),
          labelsStr, histories.length, allFieldsJson, syncedAt,
        ]);
      }
    }

    if (res.isLast || !res.nextPageToken) break;
    nextPageToken = res.nextPageToken;
  }

  const totalMain = mergeTableSheet(ss, TABS.MAIN, MAIN_HEADERS, mainRows, r => String(r[0]));
  const totalSub = mergeTableSheet(ss, TABS.SUB, SUB_HEADERS, subRows, r => String(r[0]));
  const totalHistory = mergeTableSheet(ss, TABS.HISTORY, HISTORY_HEADERS, historyRows, r => `${r[0]}|${r[9]}|${r[6]}`);

  const durationSec = ((Date.now() - startMs) / 1000).toFixed(1);
  const statusLabel = truncated ? 'PARTIAL_TIME_LIMIT' : 'OK';
  const metaSheet = getOrCreateSheet(ss, TABS.META, META_HEADERS);
  metaSheet.appendRow([syncedAt, jql, mainRows.length, subRows.length, historyRows.length, fieldRows.length, durationSec, statusLabel]);
  props.setProperty('LAST_SYNC_AT', syncedAt);

  return {
    ok: true,
    syncedAt,
    jql,
    issuesCount: mainRows.length + subRows.length,
    totalSheetIssues: totalMain + totalSub,
    mainCount: mainRows.length,
    subCount: subRows.length,
    historyRows: historyRows.length,
    totalSheetHistory: totalHistory,
    fieldsCataloged: fieldRows.length,
    durationSec: Number(durationSec),
    status: statusLabel,
  };
}

function readAllFromSheet(includeHistory) {
  const ss = getSpreadsheet();
  const mainTasks = sheetToObjects(ss.getSheetByName(TABS.MAIN));
  const subTasks = sheetToObjects(ss.getSheetByName(TABS.SUB));
  const fields = sheetToObjects(ss.getSheetByName(TABS.FIELDS));
  const meta = sheetToObjects(ss.getSheetByName(TABS.META));
  const history = includeHistory ? sheetToObjects(ss.getSheetByName(TABS.HISTORY)) : [];

  return {
    count: mainTasks.length + subTasks.length,
    mainCount: mainTasks.length,
    subCount: subTasks.length,
    historyCount: history.length,
    fieldsCount: fields.length,
    mainTasks,
    subTasks,
    history,
    fields,
    meta,
  };
}

function sheetToObjects(sheet) {
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0];
  const out = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    if (row[0] === '' || row[0] === null) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      let v = row[c];
      if (v instanceof Date) v = v.toISOString();
      obj[headers[c]] = v;
    }
    out.push(obj);
  }
  return out;
}

function fetchJiraFields(baseUrl, authHeader) {
  const resp = UrlFetchApp.fetch(baseUrl + '/rest/api/3/field', {
    method: 'get',
    headers: { Authorization: authHeader, Accept: 'application/json' },
    muteHttpExceptions: true,
  });
  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) throw new Error(`Jira /field HTTP ${code}: ${resp.getContentText().slice(0, 300)}`);
  return JSON.parse(resp.getContentText());
}

function jiraPost(url, authHeader, payload) {
  const resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: authHeader, Accept: 'application/json' },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) throw new Error(`Jira API HTTP ${code}: ${resp.getContentText().slice(0, 300)}`);
  return JSON.parse(resp.getContentText());
}

function simplifyFieldValue(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.map(simplifyFieldValue);
  if (typeof val === 'object') {
    if (val.type === 'doc' && Array.isArray(val.content)) return extractAdfText(val).trim();
    if (val.displayName) return val.displayName;
    if (val.value !== undefined) return val.value;
    if (val.name) return val.name;
    if (val.key) return val.key;
    if (val.filename) return val.filename;
    const compact = {};
    for (const k in val) {
      if (k === 'self' || k === 'avatarUrls' || k === 'iconUrl') continue;
      compact[k] = simplifyFieldValue(val[k]);
    }
    return compact;
  }
  return String(val);
}

function extractAdfText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.text) return node.text;
  if (Array.isArray(node.content)) return node.content.map(extractAdfText).join(' ');
  return '';
}

function getFieldByName(namedMap, name) {
  const v = namedMap[name];
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function truncateCell(str) {
  if (!str) return '';
  return str.length > DEFAULTS.MAX_CELL_CHARS ? str.slice(0, DEFAULTS.MAX_CELL_CHARS - 15) + '...[TRUNCATED]' : str;
}

function calcDurationSec(startIso, endIso) {
  if (!startIso || !endIso) return '';
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '';
  return Math.round((e - s) / 1000);
}

function classifyShiftIct(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  // Convert UTC ms to ICT (UTC+7) and match 06:30 / 14:30 / 22:30 shift boundaries
  const ict = new Date(d.getTime() + 7 * 3600 * 1000);
  const mins = ict.getUTCHours() * 60 + ict.getUTCMinutes();
  if (mins >= 390 && mins < 870) return 'Morning (06:30-14:30)';
  if (mins >= 870 && mins < 1350) return 'Afternoon (14:30-22:30)';
  return 'Night (22:30-06:30)';
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
