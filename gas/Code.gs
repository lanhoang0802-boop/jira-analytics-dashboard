/**
 * All-in-One Jira Analytics Dashboard | Google Apps Script Backend
 *
 * Fetches:
 *  - All Jira fields dictionary (/rest/api/3/field) -> Jira_Field_Catalog tab
 *  - Main tasks & Sub-tasks with ALL non-empty fields -> Jira_Issues tab
 *  - Full changelog history (timestamp, author, field, from, to) -> Jira_History tab
 *  - Sync metadata & stats -> Sync_Meta tab
 *
 * Credentials (JIRA_BASE_URL, JIRA_EMAIL, JIRA_API_TOKEN) are stored securely
 * in Script Properties (never in frontend code).
 */

const DEFAULTS = {
  JIRA_BASE_URL: 'https://kolbiss.jira.com',
  DEFAULT_DAYS: 7,
  MAX_ISSUES_PER_SYNC: 2000,
  PAGE_SIZE: 50,
  MAX_CELL_CHARS: 48000,
  EXECUTION_BUDGET_MS: 300000, // 5 minutes safety guard
};

const TABS = {
  ISSUES: 'Jira_Issues',
  HISTORY: 'Jira_History',
  FIELDS: 'Jira_Field_Catalog',
  META: 'Sync_Meta',
};

const ISSUE_HEADERS = [
  'Key',
  'Project',
  'Issue Type',
  'Is Subtask',
  'Parent Key',
  'Summary',
  'Status',
  'Priority',
  'Assignee',
  'Reporter',
  'Created',
  'Updated',
  'Resolved',
  'Due Date',
  'Deadline Post-production',
  'Client TAG',
  'Client',
  'Company',
  'Assessment point',
  'Labels',
  'Subtask Keys',
  'Linked Issues',
  'History Count',
  'All Fields JSON',
  'Synced_At',
];

const HISTORY_HEADERS = [
  'Issue Key',
  'Project',
  'Issue Type',
  'Is Subtask',
  'Parent Key',
  'History ID',
  'Changed At',
  'Author',
  'Field',
  'From',
  'To',
];

const FIELD_HEADERS = [
  'Field ID',
  'Field Name',
  'Custom',
  'Schema Type',
];

const META_HEADERS = [
  'Synced At',
  'JQL',
  'Issues Count',
  'Subtasks Count',
  'History Rows',
  'Fields Cataloged',
  'Duration Sec',
  'Status',
];

/**
 * Run ONCE in Apps Script Editor to initialize Script Properties,
 * then replace JIRA_API_TOKEN in Project Settings -> Script Properties.
 */
function setupScriptProperties() {
  const props = PropertiesService.getScriptProperties();
  props.setProperties({
    JIRA_BASE_URL: DEFAULTS.JIRA_BASE_URL,
    JIRA_EMAIL: 'lanhoang0802@gmail.com',
    JIRA_API_TOKEN: 'PASTE_YOUR_JIRA_API_TOKEN_HERE',
    SPREADSHEET_ID: '1Sq-91NKjSW631rRHQDiIanVPLiRbMCmIz37HaNndnmY',
    APP_PIN: '', // Optional PIN for dashboard access
  }, false);
  Logger.log('Script properties initialized. Set JIRA_API_TOKEN in Project Settings -> Script Properties.');
}

/**
 * Quick test function to run directly from the Apps Script Editor:
 * Fetches all issues, subtasks, fields, and history updated in the last 7 days.
 */
function testSyncLast7Days() {
  const res = syncJiraToSheet({ days: 7 });
  Logger.log(JSON.stringify(res, null, 2));
  return res;
}

/**
 * Optional: Install an hourly background sync for the last 7 days.
 */
function installHourlySyncTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  for (const t of triggers) {
    if (t.getHandlerFunction() === 'scheduledSyncLast7Days') {
      ScriptApp.deleteTrigger(t);
    }
  }
  ScriptApp.newTrigger('scheduledSyncLast7Days')
    .timeBased()
    .everyHours(1)
    .create();
  Logger.log('Hourly sync trigger installed.');
}

function scheduledSyncLast7Days() {
  syncJiraToSheet({ days: DEFAULTS.DEFAULT_DAYS });
}

/**
 * Web App GET entrypoint:
 *   ?action=status
 *   ?action=sync&days=7&jql=...
 *   ?action=read&includeHistory=1
 */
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
      const result = syncJiraToSheet({ days, jql: customJql, maxIssues });
      return jsonResponse(result);
    }

    // Default: read all cached tabs from Google Sheet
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
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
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
    // Write in chunks of 1000 rows to avoid Apps Script payload limits
    const chunkSize = 1000;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize);
      sheet.getRange(2 + i, 1, chunk.length, headers.length).setValues(chunk);
    }
  }
  return sheet;
}

/**
 * Merges incoming rows into an existing sheet by composite key function.
 * Existing rows whose key is not in incomingRows are preserved; matching keys are updated.
 */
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

/**
 * Core sync: fetches field catalog, issues + subtasks + all fields + changelog history.
 */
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

  // 1. Fetch Field Catalog
  const fieldCatalog = fetchJiraFields(baseUrl, authHeader);
  const fieldMap = {};
  const fieldNameToId = {};
  const fieldRows = [];
  for (const f of fieldCatalog) {
    fieldMap[f.id] = f.name;
    fieldNameToId[f.name] = f.id;
    fieldRows.push([
      f.id,
      f.name,
      Boolean(f.custom),
      (f.schema && f.schema.type) ? f.schema.type : '',
    ]);
  }
  writeTableSheet(ss, TABS.FIELDS, FIELD_HEADERS, fieldRows);

  // 2. Paginate through /rest/api/3/search/jql with *all fields + changelog
  const issueRows = [];
  const historyRows = [];
  let subtasksCount = 0;
  let nextPageToken = null;
  let truncated = false;
  const syncedAt = new Date().toISOString();

  while (issueRows.length < maxIssues) {
    if (Date.now() - startMs > DEFAULTS.EXECUTION_BUDGET_MS) {
      truncated = true;
      break;
    }

    const payload = {
      jql: jql,
      maxResults: Math.min(DEFAULTS.PAGE_SIZE, maxIssues - issueRows.length),
      fields: ['*all'],
      expand: 'changelog',
    };
    if (nextPageToken) {
      payload.nextPageToken = nextPageToken;
    }

    const res = jiraPost(baseUrl + '/rest/api/3/search/jql', authHeader, payload);
    const issues = res.issues || [];
    if (issues.length === 0) break;

    for (const iss of issues) {
      const f = iss.fields || {};
      const key = iss.key || '';
      const projectKey = (f.project && f.project.key) ? f.project.key : (key.split('-')[0] || '');
      const issueType = (f.issuetype && f.issuetype.name) ? f.issuetype.name : '';
      const isSubtask = Boolean(f.issuetype && f.issuetype.subtask);
      if (isSubtask) subtasksCount++;

      const parentKey = (f.parent && f.parent.key) ? f.parent.key : '';
      const subtaskKeys = Array.isArray(f.subtasks)
        ? f.subtasks.map(s => s.key).filter(Boolean).join(', ')
        : '';

      const linkedIssues = Array.isArray(f.issuelinks)
        ? f.issuelinks.map(formatIssueLink).filter(Boolean).join('; ')
        : '';

      // Build human-readable map of EVERY non-empty field
      const allFieldsNamed = {};
      for (const fieldId in f) {
        const val = f[fieldId];
        if (val === null || val === undefined || val === '') continue;
        if (Array.isArray(val) && val.length === 0) continue;
        if (typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length === 0) continue;

        const label = fieldMap[fieldId] || fieldId;
        allFieldsNamed[label] = simplifyFieldValue(val);
      }

      let allFieldsJson = JSON.stringify(allFieldsNamed);
      if (allFieldsJson.length > DEFAULTS.MAX_CELL_CHARS) {
        allFieldsJson = allFieldsJson.slice(0, DEFAULTS.MAX_CELL_CHARS - 20) + '...[TRUNCATED]"}';
      }

      const histories = (iss.changelog && Array.isArray(iss.changelog.histories))
        ? iss.changelog.histories
        : [];

      for (const h of histories) {
        const author = (h.author && (h.author.displayName || h.author.emailAddress)) || 'System';
        const changedAt = h.created || '';
        const hId = h.id || '';
        const items = Array.isArray(h.items) ? h.items : [];
        for (const item of items) {
          historyRows.push([
            key,
            projectKey,
            issueType,
            isSubtask,
            parentKey,
            hId,
            changedAt,
            author,
            item.field || '',
            truncateCell(item.fromString != null ? String(item.fromString) : ''),
            truncateCell(item.toString != null ? String(item.toString) : ''),
          ]);
        }
      }

      issueRows.push([
        key,
        projectKey,
        issueType,
        isSubtask,
        parentKey,
        f.summary || '',
        (f.status && f.status.name) || '',
        (f.priority && f.priority.name) || '',
        (f.assignee && f.assignee.displayName) || 'Unassigned',
        (f.reporter && f.reporter.displayName) || '',
        f.created || '',
        f.updated || '',
        f.resolutiondate || '',
        f.duedate || '',
        getFieldByName(allFieldsNamed, 'Deadline, Post-production'),
        getFieldByName(allFieldsNamed, 'Client TAG'),
        getFieldByName(allFieldsNamed, 'Client'),
        getFieldByName(allFieldsNamed, 'Company'),
        getFieldByName(allFieldsNamed, 'Assessment point'),
        Array.isArray(f.labels) ? f.labels.join(', ') : '',
        subtaskKeys,
        linkedIssues,
        histories.length,
        allFieldsJson,
        syncedAt,
      ]);
    }

    if (res.isLast || !res.nextPageToken) break;
    nextPageToken = res.nextPageToken;
  }

  const totalIssues = mergeTableSheet(ss, TABS.ISSUES, ISSUE_HEADERS, issueRows, r => String(r[0]));
  const totalHistory = mergeTableSheet(ss, TABS.HISTORY, HISTORY_HEADERS, historyRows, r => `${r[0]}|${r[5]}|${r[8]}`);

  const durationSec = ((Date.now() - startMs) / 1000).toFixed(1);
  const statusLabel = truncated ? 'PARTIAL_TIME_LIMIT' : 'OK';
  const metaSheet = getOrCreateSheet(ss, TABS.META, META_HEADERS);
  metaSheet.appendRow([
    syncedAt,
    jql,
    issueRows.length,
    subtasksCount,
    historyRows.length,
    fieldRows.length,
    durationSec,
    statusLabel,
  ]);

  props.setProperty('LAST_SYNC_AT', syncedAt);

  return {
    ok: true,
    syncedAt: syncedAt,
    jql: jql,
    issuesCount: issueRows.length,
    totalSheetIssues: totalIssues,
    subtasksCount: subtasksCount,
    historyRows: historyRows.length,
    totalSheetHistory: totalHistory,
    fieldsCataloged: fieldRows.length,
    durationSec: Number(durationSec),
    status: statusLabel,
  };
}

function readAllFromSheet(includeHistory) {
  const ss = getSpreadsheet();
  const issues = sheetToObjects(ss.getSheetByName(TABS.ISSUES));
  const fields = sheetToObjects(ss.getSheetByName(TABS.FIELDS));
  const meta = sheetToObjects(ss.getSheetByName(TABS.META));
  const history = includeHistory ? sheetToObjects(ss.getSheetByName(TABS.HISTORY)) : [];

  return {
    count: issues.length,
    historyCount: history.length,
    fieldsCount: fields.length,
    issues: issues,
    history: history,
    fields: fields,
    meta: meta,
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
      const h = headers[c];
      let v = row[c];
      if (v instanceof Date) v = v.toISOString();
      obj[h] = v;
    }
    out.push(obj);
  }
  return out;
}

function fetchJiraFields(baseUrl, authHeader) {
  const resp = UrlFetchApp.fetch(baseUrl + '/rest/api/3/field', {
    method: 'get',
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
    muteHttpExceptions: true,
  });
  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error(`Jira /field HTTP ${code}: ${resp.getContentText().slice(0, 300)}`);
  }
  return JSON.parse(resp.getContentText());
}

function jiraPost(url, authHeader, payload) {
  const resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error(`Jira API HTTP ${code}: ${resp.getContentText().slice(0, 300)}`);
  }
  return JSON.parse(resp.getContentText());
}

function simplifyFieldValue(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(simplifyFieldValue);
  }
  if (typeof val === 'object') {
    // Jira Atlassian Document Format (ADF)
    if (val.type === 'doc' && Array.isArray(val.content)) {
      return extractAdfText(val).trim();
    }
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
  if (Array.isArray(node.content)) {
    return node.content.map(extractAdfText).join(' ');
  }
  return '';
}

function formatIssueLink(link) {
  if (!link || !link.type) return '';
  if (link.outwardIssue) {
    return `${link.type.outward || 'links to'} ${link.outwardIssue.key}`;
  }
  if (link.inwardIssue) {
    return `${link.type.inward || 'linked by'} ${link.inwardIssue.key}`;
  }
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
  return str.length > DEFAULTS.MAX_CELL_CHARS
    ? str.slice(0, DEFAULTS.MAX_CELL_CHARS - 15) + '...[TRUNCATED]'
    : str;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
