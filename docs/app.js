(() => {
  'use strict';

  const STORAGE_KEYS = {
    GAS_URL: 'jira_analytics_gas_url',
    SYNC_DAYS: 'jira_analytics_sync_days',
    APP_PIN: 'jira_analytics_app_pin',
    THEME: 'jira_analytics_theme',
  };

  const state = {
    issues: [],
    issueByKey: {},
    history: [],
    fields: [],
    filteredIssues: [],
    mainTasks: [],
    subTasks: [],
    filteredHistory: [],
    mainPage: 1,
    subPage: 1,
    pageSize: 50,
    charts: {},
  };

  const $ = (id) => document.getElementById(id);

  function init() {
    applySavedTheme();
    bindEvents();

    const savedUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
    const savedDays = localStorage.getItem(STORAGE_KEYS.SYNC_DAYS) || '7';
    $('inputSyncDays').value = savedDays;

    if (savedUrl) {
      $('inputGasUrl').value = savedUrl;
      $('inputAppPin').value = localStorage.getItem(STORAGE_KEYS.APP_PIN) || '';
      fetchFromGas('read');
    } else {
      loadDemoData();
    }
  }

  function applySavedTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'dark';
    document.documentElement.setAttribute('data-theme', saved);
  }

  function bindEvents() {
    $('btnTheme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem(STORAGE_KEYS.THEME, next);
      renderCharts();
    });

    $('btnSettings').addEventListener('click', () => $('settingsDialog').showModal());
    $('btnCloseSettings').addEventListener('click', () => $('settingsDialog').close());
    $('btnCloseModal').addEventListener('click', () => $('issueDialog').close());

    $('settingsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const url = $('inputGasUrl').value.trim();
      const days = $('inputSyncDays').value.trim() || '7';
      const pin = $('inputAppPin').value.trim();
      if (!url) return;
      localStorage.setItem(STORAGE_KEYS.GAS_URL, url);
      localStorage.setItem(STORAGE_KEYS.SYNC_DAYS, days);
      localStorage.setItem(STORAGE_KEYS.APP_PIN, pin);
      $('settingsDialog').close();
      fetchFromGas('read');
    });

    $('btnLoadDemo').addEventListener('click', () => {
      $('settingsDialog').close();
      loadDemoData();
    });

    $('btnFetchMerge').addEventListener('click', () => {
      const url = localStorage.getItem(STORAGE_KEYS.GAS_URL);
      if (!url) {
        $('settingsDialog').showModal();
        return;
      }
      const days = parseInt(localStorage.getItem(STORAGE_KEYS.SYNC_DAYS) || '7', 10) || 7;
      fetchFromGas('sync', { days });
    });

    $('jsonFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          ingestDataset(parsed, `Loaded local snapshot: ${file.name}`);
        } catch (err) {
          alert('Invalid JSON file: ' + err.message);
        }
      };
      reader.readAsText(file);
    });

    [
      'globalSearch',
      'filterDateField',
      'filterDateFrom',
      'filterDateTo',
      'filterAnyValue',
      'filterProject',
      'filterStatus',
    ].forEach((id) => {
      $(id).addEventListener('input', () => {
        state.mainPage = 1;
        state.subPage = 1;
        applyFilters();
      });
    });

    $('filterAnyField').addEventListener('change', () => {
      const fieldName = $('filterAnyField').value;
      const valInput = $('filterAnyValue');
      valInput.value = '';
      valInput.disabled = !fieldName;
      populateAnyFieldDatalist(fieldName);
      state.mainPage = 1;
      state.subPage = 1;
      applyFilters();
    });

    $('btnResetFilters').addEventListener('click', () => {
      $('globalSearch').value = '';
      $('filterDateField').value = 'Created';
      $('filterDateFrom').value = '';
      $('filterDateTo').value = '';
      $('filterAnyField').value = '';
      $('filterAnyValue').value = '';
      $('filterAnyValue').disabled = true;
      $('anyFieldValueList').innerHTML = '';
      $('filterProject').value = '';
      $('filterStatus').value = '';
      state.mainPage = 1;
      state.subPage = 1;
      applyFilters();
    });

    $('btnPrevMain').addEventListener('click', () => {
      if (state.mainPage > 1) {
        state.mainPage--;
        renderMainTable();
      }
    });
    $('btnNextMain').addEventListener('click', () => {
      const maxPage = Math.max(1, Math.ceil(state.mainTasks.length / state.pageSize));
      if (state.mainPage < maxPage) {
        state.mainPage++;
        renderMainTable();
      }
    });

    $('btnPrevSub').addEventListener('click', () => {
      if (state.subPage > 1) {
        state.subPage--;
        renderSubTable();
      }
    });
    $('btnNextSub').addEventListener('click', () => {
      const maxPage = Math.max(1, Math.ceil(state.subTasks.length / state.pageSize));
      if (state.subPage < maxPage) {
        state.subPage++;
        renderSubTable();
      }
    });

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', String(b === btn));
        });
        document.querySelectorAll('.tab-panel').forEach((p) => {
          const active = p.id === `panel-${target}`;
          p.classList.toggle('active', active);
          p.hidden = !active;
        });
      });
    });

    $('historyFieldFilter').addEventListener('input', renderHistoryTable);
    $('historyAuthorFilter').addEventListener('input', renderHistoryTable);
    $('fieldPicker').addEventListener('change', renderFieldExplorer);
  }

  async function fetchFromGas(action, extraParams = {}) {
    const baseUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
    if (!baseUrl) return;
    const pin = localStorage.getItem(STORAGE_KEYS.APP_PIN) || '';

    const params = new URLSearchParams({ action, ...extraParams });
    if (pin) params.set('pin', pin);

    $('btnFetchMerge').disabled = true;
    $('syncStatusText').textContent =
      action === 'sync'
        ? `Fetching & merging last ${extraParams.days || 7} days from Jira into Google Sheet...`
        : 'Loading data from Google Sheet...';

    try {
      const resp = await fetch(`${baseUrl}?${params.toString()}`);
      const data = await resp.json();
      if (!data.ok) {
        $('syncStatusText').textContent = `Error: ${data.error || 'Request failed'}`;
        return;
      }
      if (action === 'sync') {
        $('syncStatusText').textContent =
          `Merged ${data.issuesCount} issues (Total in sheet: ${data.totalSheetIssues || data.issuesCount}) in ${data.durationSec}s. Refreshing...`;
        await fetchFromGas('read');
        return;
      }
      ingestDataset(
        data,
        `Connected · ${data.count} issues · ${data.historyCount || 0} history events · Last sync: ${formatDate(data.lastSync)}`
      );
    } catch (err) {
      $('syncStatusText').textContent = `Connection failed: ${err.message}`;
    } finally {
      $('btnFetchMerge').disabled = false;
    }
  }

  function ingestDataset(data, statusLabel) {
    state.issues = Array.isArray(data.issues) ? data.issues : [];
    state.history = Array.isArray(data.history) ? data.history : [];
    state.fields = Array.isArray(data.fields) ? data.fields : [];
    state.issueByKey = {};

    for (const iss of state.issues) {
      state.issueByKey[iss.Key] = iss;
      if (typeof iss['All Fields JSON'] === 'string' && iss['All Fields JSON']) {
        try {
          iss._parsedFields = JSON.parse(iss['All Fields JSON']);
        } catch {
          iss._parsedFields = {};
        }
      } else if (!iss._parsedFields || typeof iss._parsedFields !== 'object') {
        iss._parsedFields = {};
      }
    }

    $('syncStatusText').textContent = statusLabel;
    populateFilterDropdowns();
    populateAllFieldDropdowns();
    applyFilters();
  }

  function populateFilterDropdowns() {
    fillSelect('filterProject', uniqueValues(state.issues, 'Project'), 'All Projects');
    fillSelect('filterStatus', uniqueValues(state.issues, 'Status'), 'All Statuses');
  }

  function populateAllFieldDropdowns() {
    const names = new Set();
    state.issues.forEach((iss) => {
      Object.keys(iss._parsedFields || {}).forEach((k) => names.add(k));
    });
    const sorted = Array.from(names).sort();
    fillSelect('filterAnyField', sorted, '-- Any Field --');
    fillSelect('fieldPicker', sorted, '-- Choose a field --');
  }

  function populateAnyFieldDatalist(fieldName) {
    const dl = $('anyFieldValueList');
    dl.innerHTML = '';
    if (!fieldName) return;

    const vals = new Set();
    state.issues.forEach((iss) => {
      const str = getAnyFieldString(iss, fieldName);
      if (str) vals.add(str);
    });

    Array.from(vals).sort().slice(0, 250).forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v;
      dl.appendChild(opt);
    });
  }

  function getAnyFieldString(iss, fieldName) {
    const raw = (iss._parsedFields || {})[fieldName];
    if (raw !== undefined && raw !== null && raw !== '') {
      if (Array.isArray(raw)) return raw.join(', ');
      if (typeof raw === 'object') return JSON.stringify(raw);
      return String(raw);
    }
    const top = iss[fieldName];
    return top !== undefined && top !== null ? String(top) : '';
  }

  function isSubtaskIssue(iss) {
    if (iss['Is Subtask'] === true || String(iss['Is Subtask']).toLowerCase() === 'true') return true;
    if (iss.Project === 'IN') return true;
    const itype = String(iss['Issue Type'] || '').toLowerCase();
    return itype.includes('sub-task') || itype.includes('subtask');
  }

  function isMainTaskIssue(iss) {
    if (isSubtaskIssue(iss)) return false;
    const itype = String(iss['Issue Type'] || '').toLowerCase();
    return iss.Project === 'IPG' || itype.includes('assignment') || !iss['Parent Key'];
  }

  function fillSelect(id, values, defaultLabel) {
    const sel = $(id);
    const prev = sel.value;
    sel.innerHTML = `<option value="">${escapeHtml(defaultLabel)}</option>`;
    values.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      sel.appendChild(opt);
    });
    if (values.includes(prev)) sel.value = prev;
  }

  function uniqueValues(arr, key) {
    return Array.from(new Set(arr.map((x) => String(x[key] || '').trim()).filter(Boolean))).sort();
  }

  function applyFilters() {
    const q = $('globalSearch').value.trim().toLowerCase();
    const dateField = $('filterDateField').value || 'Created';
    const dateFrom = $('filterDateFrom').value;
    const dateTo = $('filterDateTo').value;
    const anyField = $('filterAnyField').value;
    const anyValue = $('filterAnyValue').value.trim().toLowerCase();
    const proj = $('filterProject').value;
    const status = $('filterStatus').value;

    const historyMatchedKeys = new Set();
    if (q) {
      for (const h of state.history) {
        const hay = `${h['Issue Key']} ${h.Author} ${h.Field} ${h.From} ${h.To}`.toLowerCase();
        if (hay.includes(q)) historyMatchedKeys.add(h['Issue Key']);
      }
    }

    state.filteredIssues = state.issues.filter((iss) => {
      if (proj && iss.Project !== proj) return false;
      if (status && iss.Status !== status) return false;

      if (dateFrom || dateTo) {
        const rawDate = String(iss[dateField] || '').slice(0, 10);
        if (!rawDate) return false;
        if (dateFrom && rawDate < dateFrom) return false;
        if (dateTo && rawDate > dateTo) return false;
      }

      if (anyField && anyValue) {
        const fieldStr = getAnyFieldString(iss, anyField).toLowerCase();
        if (!fieldStr.includes(anyValue)) return false;
      } else if (anyField && !anyValue) {
        if (!getAnyFieldString(iss, anyField)) return false;
      }

      if (q) {
        const baseHay = `${iss.Key} ${iss.Summary} ${iss['Parent Key']} ${iss.Client} ${iss['Client TAG']} ${iss.Labels} ${iss['All Fields JSON'] || ''}`.toLowerCase();
        if (!baseHay.includes(q) && !historyMatchedKeys.has(iss.Key)) return false;
      }
      return true;
    });

    state.mainTasks = state.filteredIssues.filter(isMainTaskIssue);
    state.subTasks = state.filteredIssues.filter(isSubtaskIssue);

    const allowedKeys = new Set(state.filteredIssues.map((i) => i.Key));
    state.filteredHistory = state.history.filter((h) => allowedKeys.has(h['Issue Key']));

    renderKPIs();
    renderCharts();
    renderMainTable();
    renderSubTable();
    renderTreeView();
    renderHistoryTable();
    renderFieldExplorer();
  }

  function renderKPIs() {
    const issues = state.filteredIssues;
    const total = issues.length;
    const doneSet = new Set(['done', 'resolved', 'closed']);
    const doneCount = issues.filter((i) => doneSet.has(String(i.Status || '').toLowerCase())).length;
    const rate = total ? Math.round((doneCount / total) * 100) : 0;
    const authors = new Set(state.filteredHistory.map((h) => h.Author).filter(Boolean));

    $('kpiMainCount').textContent = state.mainTasks.length.toLocaleString();
    $('kpiMainSub').textContent = `Out of ${total.toLocaleString()} filtered issues`;
    $('kpiSubCount').textContent = state.subTasks.length.toLocaleString();
    $('kpiSubSub').textContent = 'IN / URC / Jira sub-tasks';
    $('kpiCompletion').textContent = `${rate}%`;
    $('kpiCompletionSub').textContent = `${doneCount} resolved / closed`;
    $('kpiHistory').textContent = state.filteredHistory.length.toLocaleString();
    $('kpiHistorySub').textContent = `${authors.size} unique authors`;

    $('tabCountMain').textContent = state.mainTasks.length;
    $('tabCountSub').textContent = state.subTasks.length;
    $('tabCountHistory').textContent = state.filteredHistory.length;
    $('tabCountFields').textContent = Math.max(0, $('fieldPicker').options.length - 1);
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const textColor = isLight ? '#334155' : '#cbd5e1';
    const gridColor = isLight ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.08)';

    const dailyMap = {};
    const addDay = (iso, key) => {
      if (!iso) return;
      const d = String(iso).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
      if (!dailyMap[d]) dailyMap[d] = { created: 0, resolved: 0, changes: 0 };
      dailyMap[d][key]++;
    };
    state.filteredIssues.forEach((i) => {
      addDay(i.Created, 'created');
      addDay(i.Resolved, 'resolved');
    });
    state.filteredHistory.forEach((h) => addDay(h['Changed At'], 'changes'));
    const days = Object.keys(dailyMap).sort().slice(-14);

    upsertChart('chartDaily', 'bar', {
      labels: days,
      datasets: [
        { label: 'Created', data: days.map((d) => dailyMap[d].created), backgroundColor: '#ff6b00' },
        { label: 'Resolved', data: days.map((d) => dailyMap[d].resolved), backgroundColor: '#60d480' },
        { label: 'History Changes', data: days.map((d) => dailyMap[d].changes), backgroundColor: '#f7ba2b' },
      ],
    }, textColor, gridColor);

    const statusCounts = countBy(state.filteredIssues, 'Status');
    upsertChart('chartStatus', 'doughnut', {
      labels: Object.keys(statusCounts),
      datasets: [{
        data: Object.values(statusCounts),
        backgroundColor: ['#60d480', '#ff6b00', '#f7ba2b', '#ea5358', '#a1a1aa', '#38bdf8'],
      }],
    }, textColor, gridColor, { cutout: '60%' });

    const projCounts = topEntries(countBy(state.filteredIssues, 'Project'), 10);
    upsertChart('chartProject', 'bar', {
      labels: projCounts.map((x) => x[0]),
      datasets: [{ label: 'Issues', data: projCounts.map((x) => x[1]), backgroundColor: '#ff6b00' }],
    }, textColor, gridColor);

    const assCounts = topEntries(countBy(state.filteredIssues, 'Assignee'), 10);
    upsertChart('chartAssignee', 'bar', {
      labels: assCounts.map((x) => x[0]),
      datasets: [{ label: 'Assigned Issues', data: assCounts.map((x) => x[1]), backgroundColor: '#f7ba2b' }],
    }, textColor, gridColor, { indexAxis: 'y' });
  }

  function upsertChart(canvasId, type, data, textColor, gridColor, extraOptions = {}) {
    if (state.charts[canvasId]) state.charts[canvasId].destroy();
    const ctx = $(canvasId).getContext('2d');
    const isDonut = type === 'doughnut';
    state.charts[canvasId] = new Chart(ctx, {
      type,
      data,
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: textColor } } },
        scales: isDonut ? {} : {
          x: { ticks: { color: textColor }, grid: { color: gridColor } },
          y: { ticks: { color: textColor }, grid: { color: gridColor } },
        },
        ...extraOptions,
      },
    });
  }

  function renderMainTable() {
    const start = (state.mainPage - 1) * state.pageSize;
    const slice = state.mainTasks.slice(start, start + state.pageSize);
    const total = state.mainTasks.length;

    $('mainPaginationInfo').textContent = total
      ? `Showing ${start + 1}–${Math.min(start + state.pageSize, total)} of ${total} main tasks`
      : 'No matching main tasks';

    const tbody = $('mainTbody');
    tbody.innerHTML = '';

    slice.forEach((iss) => {
      const tr = document.createElement('tr');
      const linked = extractLinkedKeys(iss);
      tr.innerHTML = `
        <td><strong>${escapeHtml(iss.Key)}</strong></td>
        <td>${escapeHtml(iss.Project)}</td>
        <td>${escapeHtml(iss['Issue Type'])}</td>
        <td>${escapeHtml(iss.Summary)}</td>
        <td><span class="badge ${statusBadgeClass(iss.Status)}">${escapeHtml(iss.Status)}</span></td>
        <td>${escapeHtml(iss['Client TAG'] || iss.Client || '')}</td>
        <td>${escapeHtml(linked.join(', '))}</td>
        <td>${escapeHtml(formatDate(iss.Created))}</td>
        <td>${escapeHtml(formatDate(iss['Deadline Post-production'] || iss['Due Date']))}</td>
        <td>${escapeHtml(String(iss['History Count'] || 0))}</td>
        <td><button type="button" class="btn btn-secondary btn-sm">Inspect</button></td>
      `;
      tr.querySelector('button').addEventListener('click', () => openIssueModal(iss));
      tbody.appendChild(tr);
    });
  }

  function renderSubTable() {
    const start = (state.subPage - 1) * state.pageSize;
    const slice = state.subTasks.slice(start, start + state.pageSize);
    const total = state.subTasks.length;

    $('subPaginationInfo').textContent = total
      ? `Showing ${start + 1}–${Math.min(start + state.pageSize, total)} of ${total} sub-tasks`
      : 'No matching sub-tasks';

    const tbody = $('subTbody');
    tbody.innerHTML = '';

    slice.forEach((iss) => {
      const tr = document.createElement('tr');
      const parentRef = iss['Parent Key'] || extractLinkedKeys(iss).join(', ');
      tr.innerHTML = `
        <td><strong>${escapeHtml(iss.Key)}</strong> <span class="badge badge-sub">Sub</span></td>
        <td>${escapeHtml(iss.Project)}</td>
        <td>${escapeHtml(iss['Issue Type'])}</td>
        <td>${escapeHtml(parentRef)}</td>
        <td>${escapeHtml(iss.Summary)}</td>
        <td><span class="badge ${statusBadgeClass(iss.Status)}">${escapeHtml(iss.Status)}</span></td>
        <td>${escapeHtml(iss.Assignee)}</td>
        <td>${escapeHtml(iss['Client TAG'] || iss.Client || '')}</td>
        <td>${escapeHtml(formatDate(iss.Created))}</td>
        <td>${escapeHtml(formatDate(iss.Updated))}</td>
        <td>${escapeHtml(String(iss['History Count'] || 0))}</td>
        <td><button type="button" class="btn btn-secondary btn-sm">Inspect</button></td>
      `;
      tr.querySelector('button').addEventListener('click', () => openIssueModal(iss));
      tbody.appendChild(tr);
    });
  }

  function extractLinkedKeys(iss) {
    const keys = [];
    const rawLinks = String(iss['Linked Issues'] || '');
    const rawSubs = String(iss['Subtask Keys'] || '');
    const matches = (rawLinks + ' ' + rawSubs).match(/\b[A-Z]{2,10}-\d+\b/g) || [];
    matches.forEach((k) => {
      if (k !== iss.Key && !keys.includes(k)) keys.push(k);
    });
    return keys;
  }

  function renderTreeView() {
    const container = $('treeContainer');
    if (!container) return;

    const parents = state.mainTasks.filter((iss) => extractLinkedKeys(iss).length > 0 || iss.Project === 'IPG');
    $('tabCountTree').textContent = parents.length;
    $('treeCountInfo').textContent = `${parents.length} main/linked parent tasks (showing up to 100)`;
    container.innerHTML = '';

    if (!parents.length) {
      container.innerHTML = '<p class="muted">No IPG or linked parent tasks match the current filters.</p>';
      return;
    }

    parents.slice(0, 100).forEach((parent) => {
      const linkedKeys = extractLinkedKeys(parent);
      const card = document.createElement('div');
      card.className = 'tree-card';

      const head = document.createElement('div');
      head.className = 'tree-parent';
      head.innerHTML = `
        <div>
          <strong>${escapeHtml(parent.Key)}</strong>
          <span class="badge">${escapeHtml(parent.Project)}</span>
          <span class="badge ${statusBadgeClass(parent.Status)}">${escapeHtml(parent.Status)}</span>
          <span>${escapeHtml(parent.Summary)}</span>
        </div>
        <button type="button" class="btn btn-secondary btn-sm">Inspect Main</button>
      `;
      head.querySelector('button').addEventListener('click', () => openIssueModal(parent));
      card.appendChild(head);

      const childrenWrap = document.createElement('div');
      childrenWrap.className = 'tree-children';
      if (!linkedKeys.length) {
        childrenWrap.innerHTML = '<span class="muted">No linked sub-tasks recorded.</span>';
      } else {
        linkedKeys.forEach((ck) => {
          const child = state.issueByKey[ck];
          const row = document.createElement('div');
          row.className = 'tree-child-row';
          if (child) {
            row.innerHTML = `
              <strong>${escapeHtml(child.Key)}</strong>
              <span class="badge">${escapeHtml(child['Issue Type'])}</span>
              <span class="badge ${statusBadgeClass(child.Status)}">${escapeHtml(child.Status)}</span>
              <span>${escapeHtml(child.Assignee)}</span>
              <span class="muted">${escapeHtml(child.Summary)}</span>
              <button type="button" class="btn btn-ghost btn-sm">Inspect</button>
            `;
            row.querySelector('button').addEventListener('click', () => openIssueModal(child));
          } else {
            row.innerHTML = `<strong>${escapeHtml(ck)}</strong> <span class="muted">(Outside current sync window)</span>`;
          }
          childrenWrap.appendChild(row);
        });
      }
      card.appendChild(childrenWrap);
      container.appendChild(card);
    });
  }

  function renderHistoryTable() {
    const fQ = $('historyFieldFilter').value.trim().toLowerCase();
    const aQ = $('historyAuthorFilter').value.trim().toLowerCase();

    const rows = state.filteredHistory.filter((h) => {
      if (fQ && !String(h.Field || '').toLowerCase().includes(fQ)) return false;
      if (aQ && !String(h.Author || '').toLowerCase().includes(aQ)) return false;
      return true;
    });

    $('historyCountInfo').textContent = `${rows.length} events (showing latest 200)`;
    const tbody = $('historyTbody');
    tbody.innerHTML = '';

    rows.slice(0, 200).forEach((h) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${escapeHtml(formatDate(h['Changed At']))}</td>
        <td><strong>${escapeHtml(h['Issue Key'])}</strong></td>
        <td>${escapeHtml(h.Author)}</td>
        <td><span class="badge">${escapeHtml(h.Field)}</span></td>
        <td>${escapeHtml(String(h.From || ''))}</td>
        <td>${escapeHtml(String(h.To || ''))}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  function renderFieldExplorer() {
    const fieldName = $('fieldPicker').value;
    const container = $('fieldStatsContainer');
    if (!fieldName) {
      container.innerHTML = '<p class="muted">Select a field above to see every value, frequency count, and matching issues.</p>';
      return;
    }

    const counts = {};
    state.filteredIssues.forEach((iss) => {
      const val = getAnyFieldString(iss, fieldName);
      if (!val) return;
      counts[val] = (counts[val] || 0) + 1;
    });

    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 60);
    if (!sorted.length) {
      container.innerHTML = '<p class="muted">No populated values for this field in the current filter.</p>';
      return;
    }

    container.innerHTML = '';
    sorted.forEach(([val, cnt]) => {
      const div = document.createElement('div');
      div.className = 'field-stat-item';
      div.innerHTML = `<div class="val">${escapeHtml(val)}</div><div class="cnt">${cnt} issues</div>`;
      container.appendChild(div);
    });
  }

  function openIssueModal(iss) {
    $('modalIssueKey').textContent = iss.Key;
    $('modalIssueSummary').textContent = iss.Summary || '(No summary)';

    const renderFields = (filterText = '') => {
      const list = $('modalFieldsList');
      list.innerHTML = '';
      const q = filterText.trim().toLowerCase();
      const entries = Object.entries(iss._parsedFields || {});
      entries.forEach(([k, v]) => {
        const valStr = typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v);
        if (q && !k.toLowerCase().includes(q) && !valStr.toLowerCase().includes(q)) return;
        const row = document.createElement('div');
        row.className = 'kv-row';
        row.innerHTML = `<strong>${escapeHtml(k)}</strong><span>${escapeHtml(valStr)}</span>`;
        list.appendChild(row);
      });
    };

    $('modalFieldSearch').value = '';
    $('modalFieldSearch').oninput = (e) => renderFields(e.target.value);
    renderFields();

    const histList = $('modalHistoryList');
    histList.innerHTML = '';
    const issueHist = state.history.filter((h) => h['Issue Key'] === iss.Key);
    if (!issueHist.length) {
      histList.innerHTML = '<p class="muted">No changelog history recorded for this issue.</p>';
    } else {
      issueHist.forEach((h) => {
        const item = document.createElement('div');
        item.className = 'timeline-item';
        item.innerHTML = `
          <div class="timeline-meta">${escapeHtml(formatDate(h['Changed At']))} · ${escapeHtml(h.Author)}</div>
          <div><strong>${escapeHtml(h.Field)}</strong>: ${escapeHtml(h.From || '∅')} → ${escapeHtml(h.To || '∅')}</div>
        `;
        histList.appendChild(item);
      });
    }

    $('issueDialog').showModal();
  }

  function countBy(arr, key) {
    const map = {};
    arr.forEach((item) => {
      const v = String(item[key] || 'Unknown').trim() || 'Unknown';
      map[v] = (map[v] || 0) + 1;
    });
    return map;
  }

  function topEntries(obj, limit) {
    return Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, limit);
  }

  function statusBadgeClass(status) {
    const s = String(status || '').toLowerCase();
    if (s.includes('done') || s.includes('resolved') || s.includes('closed')) return 'badge-done';
    if (s.includes('progress') || s.includes('review')) return 'badge-progress';
    return 'badge-pending';
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toISOString().replace('T', ' ').slice(0, 16);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function loadDemoData() {
    const sample = {
      count: 3,
      historyCount: 3,
      lastSync: new Date().toISOString(),
      issues: [
        {
          Key: 'IPG-69766',
          Project: 'IPG',
          'Issue Type': 'Assignment',
          'Is Subtask': false,
          'Parent Key': '',
          Summary: 'Lille markeveien 11 - Sample Main Task',
          Status: 'In Progress',
          Assignee: 'Unassigned',
          'Client TAG': 'ABE',
          'Linked Issues': 'is blocked by IN-523343; is blocked by IN-523344',
          Created: new Date(Date.now() - 86400000).toISOString(),
          Updated: new Date().toISOString(),
          Resolved: '',
          'History Count': 1,
          'All Fields JSON': JSON.stringify({
            Summary: 'Lille markeveien 11 - Sample Main Task',
            Status: 'In Progress',
            'Client TAG': 'ABE',
            'RE-Photo-HDR': '24',
          }),
        },
        {
          Key: 'IN-523343',
          Project: 'IN',
          'Issue Type': 'Photo editing',
          'Is Subtask': false,
          'Parent Key': '',
          Summary: 'Sample Linked Sub-task (Photo Editing)',
          Status: 'Closed',
          Assignee: 'Athur',
          'Client TAG': 'ABE',
          'Linked Issues': 'blocks IPG-69766',
          Created: new Date(Date.now() - 80000000).toISOString(),
          Updated: new Date(Date.now() - 10000000).toISOString(),
          Resolved: new Date(Date.now() - 10000000).toISOString(),
          'History Count': 1,
          'All Fields JSON': JSON.stringify({
            Summary: 'Sample Linked Sub-task (Photo Editing)',
            Status: 'Closed',
            'Assessment point': 'unassessed..',
          }),
        },
        {
          Key: 'URC-32474',
          Project: 'URC',
          'Issue Type': 'Assignment',
          'Is Subtask': false,
          'Parent Key': '',
          Summary: 'Sample URC Main Assignment',
          Status: 'Scheduled for Processing',
          Assignee: 'Unassigned',
          'Client TAG': 'DAN',
          'Linked Issues': 'is blocked by IN-523353',
          Created: new Date(Date.now() - 40000000).toISOString(),
          Updated: new Date().toISOString(),
          Resolved: '',
          'History Count': 1,
          'All Fields JSON': JSON.stringify({
            Summary: 'Sample URC Main Assignment',
            Status: 'Scheduled for Processing',
            'Client TAG': 'DAN',
          }),
        },
      ],
      history: [
        {
          'Issue Key': 'IPG-69766',
          'Changed At': new Date(Date.now() - 40000000).toISOString(),
          Author: 'Helen',
          Field: 'Link',
          From: '',
          To: 'This work item is blocked by IN-523343',
        },
        {
          'Issue Key': 'IN-523343',
          'Changed At': new Date(Date.now() - 10000000).toISOString(),
          Author: 'Athur',
          Field: 'status',
          From: 'In Progress',
          To: 'Closed',
        },
      ],
    };
    ingestDataset(sample, 'Demo mode — click Settings to connect Apps Script or Load JSON');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
