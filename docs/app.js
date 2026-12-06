(() => {
  'use strict';

  const STORAGE_KEYS = {
    GAS_URL: 'jira_analytics_gas_url',
    APP_PIN: 'jira_analytics_app_pin',
    THEME: 'jira_analytics_theme',
  };

  const state = {
    issues: [],
    issueByKey: {},
    history: [],
    fields: [],
    filteredIssues: [],
    filteredHistory: [],
    page: 1,
    pageSize: 50,
    charts: {},
  };

  const $ = (id) => document.getElementById(id);

  function init() {
    applySavedTheme();
    bindEvents();

    const savedUrl = localStorage.getItem(STORAGE_KEYS.GAS_URL);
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
      const pin = $('inputAppPin').value.trim();
      if (!url) return;
      localStorage.setItem(STORAGE_KEYS.GAS_URL, url);
      localStorage.setItem(STORAGE_KEYS.APP_PIN, pin);
      $('settingsDialog').close();
      fetchFromGas('read');
    });

    $('btnLoadDemo').addEventListener('click', () => {
      $('settingsDialog').close();
      loadDemoData();
    });

    $('btnSync7d').addEventListener('click', () => {
      const url = localStorage.getItem(STORAGE_KEYS.GAS_URL);
      if (!url) {
        $('settingsDialog').showModal();
        return;
      }
      fetchFromGas('sync', { days: 7 });
    });

    $('jsonFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          ingestDataset(parsed, `Loaded local file: ${file.name}`);
        } catch (err) {
          alert('Invalid JSON file: ' + err.message);
        }
      };
      reader.readAsText(file);
    });

    ['globalSearch', 'filterProject', 'filterType', 'filterScope', 'filterStatus', 'filterAssignee']
      .forEach((id) => {
        $(id).addEventListener('input', () => {
          state.page = 1;
          applyFilters();
        });
      });

    $('btnResetFilters').addEventListener('click', () => {
      $('globalSearch').value = '';
      $('filterProject').value = '';
      $('filterType').value = '';
      $('filterScope').value = '';
      $('filterStatus').value = '';
      $('filterAssignee').value = '';
      state.page = 1;
      applyFilters();
    });

    $('btnPrevPage').addEventListener('click', () => {
      if (state.page > 1) {
        state.page--;
        renderIssuesTable();
      }
    });

    $('btnNextPage').addEventListener('click', () => {
      const maxPage = Math.max(1, Math.ceil(state.filteredIssues.length / state.pageSize));
      if (state.page < maxPage) {
        state.page++;
        renderIssuesTable();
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

    $('syncStatusText').textContent =
      action === 'sync' ? 'Syncing last 7 days from Jira to Google Sheet...' : 'Loading data from Google Sheet...';

    try {
      const resp = await fetch(`${baseUrl}?${params.toString()}`);
      const data = await resp.json();
      if (!data.ok) {
        $('syncStatusText').textContent = `Error: ${data.error || 'Request failed'}`;
        return;
      }
      if (action === 'sync') {
        $('syncStatusText').textContent =
          `Synced ${data.issuesCount} issues (${data.historyRows} history rows) in ${data.durationSec}s. Reloading...`;
        await fetchFromGas('read');
        return;
      }
      ingestDataset(
        data,
        `Connected · ${data.count} issues · ${data.historyCount || 0} history events · Last sync: ${formatDate(data.lastSync)}`
      );
    } catch (err) {
      $('syncStatusText').textContent = `Connection failed: ${err.message}`;
    }
  }

  function ingestDataset(data, statusLabel) {
    state.issues = Array.isArray(data.issues) ? data.issues : [];
    state.history = Array.isArray(data.history) ? data.history : [];
    state.fields = Array.isArray(data.fields) ? data.fields : [];
    state.issueByKey = {};

    // Pre-parse All Fields JSON once for fast searching & field explorer
    for (const iss of state.issues) {
      state.issueByKey[iss.Key] = iss;
      if (typeof iss['All Fields JSON'] === 'string' && iss['All Fields JSON']) {
        try {
          iss._parsedFields = JSON.parse(iss['All Fields JSON']);
        } catch {
          iss._parsedFields = {};
        }
      } else if (iss._parsedFields && typeof iss._parsedFields === 'object') {
        // already parsed
      } else {
        iss._parsedFields = {};
      }
    }

    $('syncStatusText').textContent = statusLabel;
    populateFilterDropdowns();
    populateFieldPicker();
    applyFilters();
  }

  function populateFilterDropdowns() {
    fillSelect('filterProject', uniqueValues(state.issues, 'Project'), 'All Projects');
    fillSelect('filterType', uniqueValues(state.issues, 'Issue Type'), 'All Types');
    fillSelect('filterStatus', uniqueValues(state.issues, 'Status'), 'All Statuses');
    fillSelect('filterAssignee', uniqueValues(state.issues, 'Assignee'), 'All Assignees');
  }

  function populateFieldPicker() {
    const names = new Set();
    state.issues.forEach((iss) => {
      Object.keys(iss._parsedFields || {}).forEach((k) => names.add(k));
    });
    fillSelect('fieldPicker', Array.from(names).sort(), '-- Choose a field --');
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
    const proj = $('filterProject').value;
    const type = $('filterType').value;
    const scope = $('filterScope').value;
    const status = $('filterStatus').value;
    const assignee = $('filterAssignee').value;

    // Build set of issue keys matching history query if q is non-empty
    const historyMatchedKeys = new Set();
    if (q) {
      for (const h of state.history) {
        const hay = `${h['Issue Key']} ${h.Author} ${h.Field} ${h.From} ${h.To}`.toLowerCase();
        if (hay.includes(q)) historyMatchedKeys.add(h['Issue Key']);
      }
    }

    state.filteredIssues = state.issues.filter((iss) => {
      if (proj && iss.Project !== proj) return false;
      if (type && iss['Issue Type'] !== type) return false;
      const isSub = iss['Is Subtask'] === true || String(iss['Is Subtask']).toLowerCase() === 'true';
      if (scope === 'main' && isSub) return false;
      if (scope === 'subtask' && !isSub) return false;
      if (status && iss.Status !== status) return false;
      if (assignee && iss.Assignee !== assignee) return false;

      if (q) {
        const baseHay = `${iss.Key} ${iss.Summary} ${iss['Parent Key']} ${iss.Client} ${iss['Client TAG']} ${iss.Labels} ${iss['All Fields JSON'] || ''}`.toLowerCase();
        if (!baseHay.includes(q) && !historyMatchedKeys.has(iss.Key)) return false;
      }
      return true;
    });

    const allowedKeys = new Set(state.filteredIssues.map((i) => i.Key));
    state.filteredHistory = state.history.filter((h) => allowedKeys.has(h['Issue Key']));

    renderKPIs();
    renderCharts();
    renderIssuesTable();
    renderTreeView();
    renderHistoryTable();
    renderFieldExplorer();
  }

  function renderKPIs() {
    const issues = state.filteredIssues;
    const total = issues.length;
    const subCount = issues.filter((i) => i['Is Subtask'] === true || String(i['Is Subtask']).toLowerCase() === 'true').length;
    const mainCount = total - subCount;

    const doneSet = new Set(['done', 'resolved', 'closed']);
    const doneCount = issues.filter((i) => doneSet.has(String(i.Status || '').toLowerCase())).length;
    const rate = total ? Math.round((doneCount / total) * 100) : 0;

    let cycleSum = 0;
    let cycleCnt = 0;
    issues.forEach((i) => {
      if (i.Created && i.Resolved) {
        const ms = new Date(i.Resolved) - new Date(i.Created);
        if (ms > 0 && Number.isFinite(ms)) {
          cycleSum += ms / 3600000;
          cycleCnt++;
        }
      }
    });
    const avgCycle = cycleCnt ? (cycleSum / cycleCnt).toFixed(1) + 'h' : '--';

    const authors = new Set(state.filteredHistory.map((h) => h.Author).filter(Boolean));

    $('kpiTotal').textContent = total.toLocaleString();
    $('kpiTotalSub').textContent = `${mainCount} main · ${subCount} sub-tasks`;
    $('kpiCompletion').textContent = `${rate}%`;
    $('kpiCompletionSub').textContent = `${doneCount} resolved / closed`;
    $('kpiCycle').textContent = avgCycle;
    $('kpiCycleSub').textContent = `${cycleCnt} completed issues`;
    $('kpiHistory').textContent = state.filteredHistory.length.toLocaleString();
    $('kpiHistorySub').textContent = `${authors.size} unique authors`;

    $('tabCountIssues').textContent = total;
    $('tabCountHistory').textContent = state.filteredHistory.length;
    $('tabCountFields').textContent = $('fieldPicker').options.length - 1;
  }

  function renderCharts() {
    if (typeof Chart === 'undefined') return;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const textColor = isLight ? '#334155' : '#cbd5e1';
    const gridColor = isLight ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.08)';

    // 1. Daily Activity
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

    // 2. Status Donut
    const statusCounts = countBy(state.filteredIssues, 'Status');
    upsertChart('chartStatus', 'doughnut', {
      labels: Object.keys(statusCounts),
      datasets: [{
        data: Object.values(statusCounts),
        backgroundColor: ['#60d480', '#ff6b00', '#f7ba2b', '#ea5358', '#a1a1aa', '#38bdf8'],
      }],
    }, textColor, gridColor, { cutout: '60%' });

    // 3. Project Bar
    const projCounts = topEntries(countBy(state.filteredIssues, 'Project'), 10);
    upsertChart('chartProject', 'bar', {
      labels: projCounts.map((x) => x[0]),
      datasets: [{ label: 'Issues', data: projCounts.map((x) => x[1]), backgroundColor: '#ff6b00' }],
    }, textColor, gridColor);

    // 4. Assignee Horizontal Bar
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

  function renderIssuesTable() {
    const start = (state.page - 1) * state.pageSize;
    const slice = state.filteredIssues.slice(start, start + state.pageSize);
    const total = state.filteredIssues.length;

    $('issuesPaginationInfo').textContent = total
      ? `Showing ${start + 1}–${Math.min(start + state.pageSize, total)} of ${total} issues`
      : 'No matching issues';

    const tbody = $('issuesTbody');
    tbody.innerHTML = '';

    slice.forEach((iss) => {
      const tr = document.createElement('tr');
      const isSub = iss['Is Subtask'] === true || String(iss['Is Subtask']).toLowerCase() === 'true';
      const statusCls = statusBadgeClass(iss.Status);
      tr.innerHTML = `
        <td><strong>${escapeHtml(iss.Key)}</strong>${isSub ? ' <span class="badge badge-sub">Sub</span>' : ''}</td>
        <td>${escapeHtml(iss.Project)}</td>
        <td>${escapeHtml(iss['Issue Type'])}</td>
        <td>${escapeHtml(iss.Summary)}</td>
        <td><span class="badge ${statusCls}">${escapeHtml(iss.Status)}</span></td>
        <td>${escapeHtml(iss.Assignee)}</td>
        <td>${escapeHtml(iss['Client TAG'] || iss.Client || '')}</td>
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

    const parents = state.filteredIssues.filter((iss) => {
      const linked = extractLinkedKeys(iss);
      return linked.length > 0 || iss.Project === 'IPG';
    });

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
            row.innerHTML = `<strong>${escapeHtml(ck)}</strong> <span class="muted">(Outside current 7-day sync window)</span>`;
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
      const raw = (iss._parsedFields || {})[fieldName];
      if (raw === undefined || raw === null || raw === '') return;
      const val = Array.isArray(raw) ? raw.join(', ') : (typeof raw === 'object' ? JSON.stringify(raw) : String(raw));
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
      historyCount: 4,
      lastSync: new Date().toISOString(),
      issues: [
        {
          Key: 'URC-32474',
          Project: 'URC',
          'Issue Type': 'Assignment',
          'Is Subtask': false,
          'Parent Key': '',
          Summary: 'Sample Assignment (Connect GAS Web App in Settings)',
          Status: 'Scheduled for Processing',
          Assignee: 'Unassigned',
          'Client TAG': 'ABE',
          Created: new Date(Date.now() - 86400000).toISOString(),
          Updated: new Date().toISOString(),
          Resolved: '',
          'History Count': 2,
          'All Fields JSON': JSON.stringify({
            Summary: 'Sample Assignment',
            Status: 'Scheduled for Processing',
            'Client TAG': 'ABE',
            'RE-Photo-HDR': '24',
          }),
        },
        {
          Key: 'WTP-5644',
          Project: 'WTP',
          'Issue Type': 'Sub-Task',
          'Is Subtask': true,
          'Parent Key': 'WTP-5600',
          Summary: 'Sample Sub-Task with History',
          Status: 'In Progress',
          Assignee: 'Ken',
          'Client TAG': 'QRD',
          Created: new Date(Date.now() - 172800000).toISOString(),
          Updated: new Date().toISOString(),
          Resolved: '',
          'History Count': 1,
          'All Fields JSON': JSON.stringify({
            Summary: 'Sample Sub-Task with History',
            Status: 'In Progress',
            'Responsible Operator': 'Ken',
          }),
        },
        {
          Key: 'IN-523352',
          Project: 'IN',
          'Issue Type': 'Photo editing',
          'Is Subtask': false,
          'Parent Key': '',
          Summary: 'Sample Completed Photo Editing Task',
          Status: 'Closed',
          Assignee: 'Athur',
          'Client TAG': 'BLK',
          Created: new Date(Date.now() - 259200000).toISOString(),
          Updated: new Date(Date.now() - 10000000).toISOString(),
          Resolved: new Date(Date.now() - 10000000).toISOString(),
          'History Count': 1,
          'All Fields JSON': JSON.stringify({
            Summary: 'Sample Completed Photo Editing Task',
            Status: 'Closed',
            'Assessment point': 'unassessed..',
          }),
        },
      ],
      history: [
        {
          'Issue Key': 'URC-32474',
          'Changed At': new Date(Date.now() - 40000000).toISOString(),
          Author: 'Helen',
          Field: 'Link',
          From: '',
          To: 'This work item is blocked by IN-523353',
        },
        {
          'Issue Key': 'WTP-5644',
          'Changed At': new Date(Date.now() - 30000000).toISOString(),
          Author: 'Hoang Tu',
          Field: 'Responsible Operator',
          From: '',
          To: 'Ken',
        },
        {
          'Issue Key': 'IN-523352',
          'Changed At': new Date(Date.now() - 10000000).toISOString(),
          Author: 'Athur',
          Field: 'status',
          From: 'In Progress',
          To: 'Closed',
        },
      ],
    };
    ingestDataset(sample, 'Demo mode — click Settings to connect your Google Apps Script URL or Load JSON');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
