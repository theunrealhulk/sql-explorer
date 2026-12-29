// <table-details> — a 4-tab element (Data, Structure, Relations, SQL) for a
// selected table. Renders in the light DOM so global daisyUI/Tailwind styles apply.
class TableDetails extends HTMLElement {
  static get observedAttributes() {
    return ['cs', 'database', 'schema', 'table', 'tabs'];
  }

  constructor() {
    super();
    this.page = 1;
    this.pageSize = 50;
    this.hiddenColumns = new Set();
    this._showOnlyRequired = false;
    this._requiredPreviousHidden = null;
    this._syncColumnChooser = null;
    this.dataView = 'table';
    this.search = '';
    this.fuzzy = false;
    this.caseSensitive = false;
    this.exact = false;
    this._searchTimer = null;
    this._jsonEditor = null;
    this._jsonCollapsed = new Set();
    this._jsonSearch = '';
    this._lastData = null;
    this._colFilter = '';
    this._colMenuOpen = false;
    this._colFilters = {};
    this._structColFilters = {};
    this._structSortCol = null;
    this._structSortDir = 1;
    this._editMeta = null;
    this._selectedKeys = new Set();
    this._lastCheckedIndex = null;
    this._pendingRows = [];
    this._pendingError = '';
    this._primaryKeys = [];
    this._lookupVersion = 0;
    this._foreignKeys = [];
    this._foreignKeyVersion = 0;
    this._referenceCheckVersion = 0;
    this._referenceCheckCache = new Map();
    this._referenceCheckQueue = [];
    this._referenceChecksRunning = 0;
    this._structColumns = [];
    this._structureVersion = 0;
    this._structureStatus = 'loading';
    this._uid = 'td-' + Math.random().toString(36).slice(2);
  }

  get cs() { return this.getAttribute('cs') || ''; }
  get database() { return this.getAttribute('database') || ''; }
  get schema() { return this.getAttribute('schema') || 'dbo'; }
  get table() { return this.getAttribute('table') || ''; }
  get tabId() { return this.getAttribute('tab-id') || ''; }
  storeKey(k) { return window.tabKey(this.tabId, k); }

  // Which tabs to render. Defaults to all four; a comma-separated `tabs`
  // attribute (e.g. tabs="Data,Structure") restricts and orders them.
  get allowedTabs() {
    const attr = this.getAttribute('tabs');
    const all = ['Data', 'Structure', 'Relations', 'SQL'];
    if (!attr) return all;
    const picked = attr.split(',').map(s => s.trim()).filter(s => all.includes(s));
    return picked.length ? picked : all;
  }

  connectedCallback() {
    // Close the column dropdown when clicking anywhere outside it (native
    // <details> stays open otherwise).
    this._onDocClick = (e) => {
      const dd = this.querySelector('[data-colslot] details.dropdown');
      if (dd && dd.open && !dd.contains(e.target)) {
        dd.open = false;
        this._colMenuOpen = false;
      }
    };
    document.addEventListener('click', this._onDocClick);
    this.renderShell();
    this.loadTableState();
    this.buildDataPanel();
    const allowed = this.allowedTabs;
    if (allowed.includes('Data')) { this.loadPrimaryKeys(); this.loadForeignKeys(); this.loadData(); }
    if (allowed.includes('Data') || allowed.includes('Structure')) this.loadStructure();
    if (allowed.includes('Relations')) this.loadRelations();
  }

  disconnectedCallback() {
    if (this._onDocClick) document.removeEventListener('click', this._onDocClick);
    this._lookupVersion++;
    this._foreignKeyVersion++;
    this.resetReferenceChecks();
    this._structureVersion++;
    if (this._relKeyHandler) {
      window.removeEventListener('keydown', this._relKeyHandler);
      window.removeEventListener('keyup', this._relKeyHandler);
      this._relKeyHandler = null;
    }
    if (this._jsonEditor) { this._jsonEditor.destroy(); this._jsonEditor = null; }
    if (this._relSim) { this._relSim.stop(); this._relSim = null; }
    if (this._sqlCtrl) { this._sqlCtrl.destroy(); this._sqlCtrl = null; }
    this._sqlTab = false;
    this.closeRowContextMenu();
    this.closeNodeOverlay();
  }

  attributeChangedCallback() {
    if (!this.isConnected) return;
    this.page = 1;
    this.hiddenColumns = new Set();
    this.search = '';
    this.fuzzy = false;
    this.caseSensitive = false;
    this.exact = false;
    this._colFilter = '';
    this._colMenuOpen = false;
    this._colFilters = {};
    this._structColFilters = {};
    this._structSortCol = null;
    this._structSortDir = 1;
    this._editMeta = null;
    this._primaryKeys = [];
    this._lookupVersion++;
    this._foreignKeys = [];
    this._foreignKeyVersion++;
    this.resetReferenceChecks();
    this._structColumns = [];
    this._structureVersion++;
    this._structureStatus = 'loading';
    this._syncColumnChooser = null;
    this._pendingRows = [];
    this._pendingError = '';
    if (this._sqlCtrl) { this._sqlCtrl.destroy(); this._sqlCtrl = null; }
    this._sqlTab = false;
    this.renderShell();
    this.loadTableState();
    this.buildDataPanel();
    const allowed = this.allowedTabs;
    if (allowed.includes('Data')) { this.loadPrimaryKeys(); this.loadForeignKeys(); this.loadData(); }
    if (allowed.includes('Data') || allowed.includes('Structure')) this.loadStructure();
    if (allowed.includes('Relations')) this.loadRelations();
  }

  async api(path, body) {
    const res = await fetch('/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 404 && (path === 'primary-keys' || path === 'primary-key-row' ||
        path === 'matching-primary-keys' || path === 'foreign-key-references' || path === 'foreign-key-lookup')) {
      throw new Error('The server does not have the related-row API. Rebuild and restart the server.');
    }
    return res.json();
  }

  // Persist per-table UI state (hidden columns + per-column filters) so it
  // survives a refresh. Keyed by the table's fully-qualified identity.
  stateKey() {
    return this.storeKey('sql-explorer-tablestate:' + this.database + '.' + this.schema + '.' + this.table);
  }

  loadTableState() {
    this.dataView = localStorage.getItem(this.storeKey('data-view')) || 'table';
    this.hiddenColumns = new Set();
    this._showOnlyRequired = true;
    this._requiredPreviousHidden = new Set();
    this._colFilters = {};
    this._lastFilterCol = null;
    this._sortCol = null;
    this._sortDir = 1;
    this.search = '';
    this.fuzzy = false;
    this.caseSensitive = false;
    this.exact = false;
    this._structColFilters = {};
    this._structSortCol = null;
    this._structSortDir = 1;
    this._jsonCollapsed = new Set();
    this._jsonSearch = '';
    try {
      const raw = localStorage.getItem(this.stateKey());
      if (!raw) return;
      const s = JSON.parse(raw);
      if (Array.isArray(s.hidden)) {
        this.hiddenColumns = new Set(s.hidden);
        this._showOnlyRequired = false;
        this._requiredPreviousHidden = null;
      }
      if (s.showOnlyRequired === false) {
        this._showOnlyRequired = false;
        this._requiredPreviousHidden = null;
      }
      if (s.showOnlyRequired === true && Array.isArray(s.requiredPreviousHidden)) {
        this._showOnlyRequired = true;
        this._requiredPreviousHidden = new Set(s.requiredPreviousHidden);
      }
      if (s.filters && typeof s.filters === 'object') this._colFilters = s.filters;
      if (typeof s.sortCol === 'string') this._sortCol = s.sortCol;
      if (s.sortDir === -1 || s.sortDir === 1) this._sortDir = s.sortDir;
      if (typeof s.search === 'string') this.search = s.search;
      if (typeof s.fuzzy === 'boolean') this.fuzzy = s.fuzzy;
      if (typeof s.caseSensitive === 'boolean') this.caseSensitive = s.caseSensitive;
      if (typeof s.exact === 'boolean') this.exact = s.exact;
      if (s.structFilters && typeof s.structFilters === 'object') this._structColFilters = s.structFilters;
      if (typeof s.structSortCol === 'string') this._structSortCol = s.structSortCol;
      if (s.structSortDir === -1 || s.structSortDir === 1) this._structSortDir = s.structSortDir;
      if (Array.isArray(s.jsonCollapsed)) this._jsonCollapsed = new Set(s.jsonCollapsed);
      if (typeof s.jsonSearch === 'string') this._jsonSearch = s.jsonSearch;
    } catch (_) { /* ignore corrupt state */ }
  }

  saveTableState() {
    if (window.saveEnabled && !window.saveEnabled('tableData')) return;
    try {
      localStorage.setItem(this.stateKey(), JSON.stringify({
        hidden: [...this.hiddenColumns],
        showOnlyRequired: this._showOnlyRequired,
        requiredPreviousHidden: this._requiredPreviousHidden ? [...this._requiredPreviousHidden] : null,
        filters: this._colFilters,
        sortCol: this._sortCol,
        sortDir: this._sortDir,
        search: this.search,
        fuzzy: this.fuzzy,
        caseSensitive: this.caseSensitive,
        exact: this.exact,
        structFilters: this._structColFilters,
        structSortCol: this._structSortCol,
        structSortDir: this._structSortDir,
        jsonCollapsed: [...this._jsonCollapsed],
        jsonSearch: this._jsonSearch,
      }));
    } catch (_) { /* ignore quota/serialisation errors */ }
  }

  renderShell() {
    const panel = 'tab-content bg-base-100 border-base-300 p-4';
    const allowed = this.allowedTabs;
    const saved = localStorage.getItem(this.storeKey('table-tab')) || 'Data';
    const active = allowed.includes(saved) ? saved : allowed[0];
    const tab = (label, panelName, body) =>
      '<input type="radio" name="' + this._uid + '" role="tab" class="tab" aria-label="' + label + '"' +
        ' data-tab="' + label + '"' + (label === active ? ' checked' : '') + ' />' +
      '<div role="tabpanel" class="' + panel + '" data-panel="' + panelName + '" data-tabpanel="' + label + '">' + (body || '') + '</div>';
    const defs = {
      Data: () => tab('Data', 'data', ''),
      Structure: () => tab('Structure', 'structure', ''),
      Relations: () => tab('Relations', 'relations', ''),
      SQL: () => tab('SQL', 'sql', ''),
    };
    // When only one tab is allowed, render its panel bare (no tab bar) so the
    // component can be embedded inside another tabbed host without nesting.
    if (allowed.length === 1) {
      const only = allowed[0];
      const panelName = { Data: 'data', Structure: 'structure', Relations: 'relations', SQL: 'sql' }[only];
      this.innerHTML =
        '<div role="tabpanel" class="bg-base-100" data-panel="' + panelName + '" data-tabpanel="' + only + '"></div>';
      return;
    }
    this.innerHTML =
      '<div role="tablist" class="tabs tabs-lift">' +
        allowed.map(label => defs[label]()).join('') +
      '</div>';
    // Persist the active tab whenever it changes
    this.querySelectorAll('input[role="tab"]').forEach(input => {
      input.addEventListener('change', () => {
        if (!input.checked) return;
        const label = input.getAttribute('aria-label');
        localStorage.setItem(this.storeKey('table-tab'), label);
        if (label === 'SQL') this.loadSqlTab();
        requestAnimationFrame(() => window.pinScrollAreas(this));
      });
    });
    if (active === 'SQL') this.loadSqlTab();
    this.initSqlIndicator({ cs: this.cs, database: this.database, schema: this.schema, table: this.table, tabId: this.tabId });
    if (window.updateCrumbActions) window.updateCrumbActions();
  }

  // Shows a yellow dot on the "SQL" tab while its editor holds text: seeded from
  // the saved editor contents, then kept live by the editor's change events.
  initSqlIndicator(opts) {
    const input = this.querySelector('input[role="tab"][aria-label="SQL"]');
    if (!input) return;
    let saved = '';
    try {
      if (window.SqlScratchTab) {
        const key = window.SqlScratchTab._storageKey(opts);
        const draft = window.SqlScratchTab.getDraft(key);
        saved = draft !== undefined ? draft : localStorage.getItem(key) || '';
      }
    } catch (_) { /* ignore */ }
    input.classList.toggle('has-sql', !!saved.trim());
    if (this._sqlIndicatorBound) return;
    this._sqlIndicatorBound = true;
    this.addEventListener('sql-content-change', (e) => {
      const panel = this.panel('sql');
      const tab = this.querySelector('input[role="tab"][aria-label="SQL"]');
      if (!panel || !tab || !panel.contains(e.target)) return;
      const has = !!(e.detail && e.detail.hasText);
      if (tab.classList.contains('has-sql') === has) return;
      tab.classList.toggle('has-sql', has);
      if (window.updateCrumbActions) window.updateCrumbActions();
    });
  }

  // Exposes a small controller so an external UI (the breadcrumb action
  // buttons) can drive tab switching.
  get tabController() {
    const self = this;
    return {
      tabs: () => self.allowedTabs,
      activeTab: () => {
        const checked = self.querySelector('input[role="tab"]:checked');
        return checked ? checked.getAttribute('aria-label') : self.allowedTabs[0];
      },
      select: (label) => {
        const input = self.querySelector('input[role="tab"][aria-label="' + label + '"]');
        if (!input) return;
        input.checked = true;
        input.dispatchEvent(new Event('change'));
      },
    };
  }

  // Mounts the shared editable SQL editor into the SQL tab, once.
  loadSqlTab() {
    if (this._sqlTab || !window.SqlScratchTab) return;
    const target = this.panel('sql');
    if (!target) return;
    this._sqlTab = true;
    window.SqlScratchTab.mount(target, { cs: this.cs, database: this.database, schema: this.schema, table: this.table, tabId: this.tabId })
      .then(ctrl => { this._sqlCtrl = ctrl; });
  }

  panel(name) {
    return this.querySelector('[data-panel="' + name + '"]');
  }

  info(target, text) {
    target.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'text-base-content/60';
    p.textContent = text;
    target.appendChild(p);
  }

  // Empty-results state for the Data tab. If column filters are active, shows a
  // "Clear filters" button so a filter that matches nothing can still be reset
  // (the table headers, which normally hold the clear icon, aren't rendered).
  emptyData(target) {
    target.innerHTML = '';
    const active = Object.keys(this._colFilters).filter(k => this._colFilters[k]);
    if (!active.length) { this.info(target, 'No rows.'); return; }
    const wrap = document.createElement('div');
    wrap.className = 'flex items-center gap-3';
    const p = document.createElement('p');
    p.className = 'text-base-content/60';
    p.textContent = 'No rows match the active filter.';
    // Undo just the most recent filter when we know which one emptied the results.
    const last = this._lastFilterCol && this._colFilters[this._lastFilterCol] ? this._lastFilterCol : null;
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm btn-ghost text-error';
    btn.innerHTML = '<i data-lucide="filter-x" class="size-4"></i> ' + (last ? 'Clear last filter' : 'Clear filters');
    if (last) btn.title = 'Remove the filter on ' + last;
    btn.addEventListener('click', () => {
      if (last) delete this._colFilters[last];
      else this._colFilters = {};
      this._lastFilterCol = null;
      this.saveTableState();
      this.page = 1;
      this.loadData();
    });
    wrap.appendChild(p);
    wrap.appendChild(btn);
    target.appendChild(wrap);
    if (window.lucide) window.lucide.createIcons({ root: wrap });
  }

  error(target, text) {
    target.innerHTML = '';
    const div = document.createElement('div');
    div.setAttribute('role', 'alert');
    div.className = 'alert alert-error alert-soft';
    div.textContent = text;
    target.appendChild(div);
  }

  // ---- Data tab ----------------------------------------------------------
  // Builds the persistent search bar (fuzzy + case-sensitive toggles and a
  // large text input) plus a results container. Kept separate from renderData
  // so typing in the search box doesn't lose focus on every reload.
  buildDataPanel() {
    this._syncColumnChooser = null;
    const target = this.panel('data');
    if (!target) return;
    target.innerHTML = '';

    const bar = document.createElement('div');
    bar.className = 'mb-3 flex flex-wrap items-center gap-3';

    // Table / JSON view toggle (shares the line with the search input).
    const viewBar = document.createElement('div');
    viewBar.className = 'join';
    [['table', 'Table'], ['json', 'JSON']].forEach(([mode, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.view = mode;
      btn.className = 'btn btn-sm join-item' + (this.dataView === mode ? ' btn-active btn-primary' : '');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        if (this.dataView === mode) return;
        this.dataView = mode;
        localStorage.setItem(this.storeKey('data-view'), mode);
        viewBar.querySelectorAll('button').forEach(b => {
          b.classList.toggle('btn-active', b.dataset.view === mode);
          b.classList.toggle('btn-primary', b.dataset.view === mode);
        });
        if (this._lastData) this.renderData(this.results(), this._lastData);
      });
      viewBar.appendChild(btn);
    });

    const fuzzyLabel = document.createElement('label');
    fuzzyLabel.className = 'label cursor-pointer gap-2';
    const fuzzyBox = document.createElement('input');
    fuzzyBox.type = 'checkbox';
    fuzzyBox.className = 'checkbox checkbox-sm';
    fuzzyBox.checked = this.fuzzy;
    const fuzzyText = document.createElement('span');
    fuzzyText.className = 'label-text whitespace-nowrap';
    fuzzyText.textContent = 'Fuzzy';
    fuzzyLabel.append(fuzzyBox, fuzzyText);

    const caseLabel = document.createElement('label');
    caseLabel.className = 'label cursor-pointer gap-2';
    const caseBox = document.createElement('input');
    caseBox.type = 'checkbox';
    caseBox.className = 'checkbox checkbox-sm';
    caseBox.checked = this.caseSensitive;
    const caseText = document.createElement('span');
    caseText.className = 'label-text whitespace-nowrap';
    caseText.textContent = 'Case sensitive';
    caseLabel.append(caseBox, caseText);

    const exactLabel = document.createElement('label');
    exactLabel.className = 'label cursor-pointer gap-2';
    const exactBox = document.createElement('input');
    exactBox.type = 'checkbox';
    exactBox.className = 'checkbox checkbox-sm';
    exactBox.checked = this.exact;
    const exactText = document.createElement('span');
    exactText.className = 'label-text whitespace-nowrap';
    exactText.textContent = 'Exact match';
    exactLabel.append(exactBox, exactText);

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'input input-bordered input-lg grow';
    input.placeholder = 'Search all columns for a value…';
    input.value = this.search;

    // Slot filled by renderData with the column chooser for the current data.
    const colSlot = document.createElement('div');
    colSlot.setAttribute('data-colslot', '');
    // Fuzzy and Exact match are mutually exclusive.
    fuzzyBox.addEventListener('change', () => {
      this.fuzzy = fuzzyBox.checked;
      if (this.fuzzy) { this.exact = false; exactBox.checked = false; }
      this.saveTableState();
      if (this.search) { this.page = 1; this.loadData(); }
    });
    exactBox.addEventListener('change', () => {
      this.exact = exactBox.checked;
      if (this.exact) { this.fuzzy = false; fuzzyBox.checked = false; }
      this.saveTableState();
      if (this.search) { this.page = 1; this.loadData(); }
    });
    caseBox.addEventListener('change', () => {
      this.caseSensitive = caseBox.checked;
      this.saveTableState();
      if (this.search) { this.page = 1; this.loadData(); }
    });
    input.addEventListener('input', () => {
      clearTimeout(this._searchTimer);
      this._searchTimer = setTimeout(() => {
        this.search = input.value.trim();
        this.saveTableState();
        this.page = 1;
        this.loadData();
      }, 300);
    });

    bar.append(colSlot, viewBar, fuzzyLabel, caseLabel, exactLabel, input);
    target.appendChild(bar);

    const lookupError = document.createElement('div');
    lookupError.setAttribute('data-lookup-error', '');
    lookupError.setAttribute('role', 'alert');
    lookupError.className = 'alert alert-warning alert-soft mb-3 hidden';
    target.appendChild(lookupError);

    const columnError = document.createElement('div');
    columnError.setAttribute('data-column-error', '');
    columnError.setAttribute('role', 'alert');
    columnError.className = 'alert alert-warning alert-soft mb-3 hidden';
    target.appendChild(columnError);

    const foreignKeyError = document.createElement('div');
    foreignKeyError.setAttribute('data-foreign-key-error', '');
    foreignKeyError.setAttribute('role', 'alert');
    foreignKeyError.className = 'alert alert-warning alert-soft mb-3 hidden';
    target.appendChild(foreignKeyError);

    const results = document.createElement('div');
    results.setAttribute('data-results', '');
    results.setAttribute('data-pin', '');
    results.style.display = 'flex';
    results.style.flexDirection = 'column';
    results.style.minHeight = '0';
    target.appendChild(results);
  }

  results() {
    return this.panel('data').querySelector('[data-results]');
  }

  async loadPrimaryKeys() {
    const version = ++this._lookupVersion;
    try {
      const d = await this.api('primary-keys', { connectionString: this.cs, database: this.database });
      if (!d.ok) throw new Error(d.error || 'Failed to load primary keys.');
      if (version !== this._lookupVersion) return;
      this._primaryKeys = d.keys;
      this.updateReferenceCells();
      this.updatePrimaryKeyIndicators();
    } catch (e) {
      if (version !== this._lookupVersion) return;
      const error = this.querySelector('[data-lookup-error]');
      if (error) {
        error.textContent = 'Related-row lookup unavailable: ' + ((e && e.message) || 'Failed to load primary keys.');
        error.classList.remove('hidden');
      }
    }
  }

  async loadForeignKeys() {
    const version = ++this._foreignKeyVersion;
    try {
      const d = await this.api('foreign-key-references', {
        connectionString: this.cs, database: this.database, schema: this.schema, table: this.table,
      });
      if (!d.ok) throw new Error(d.error || 'Failed to load foreign keys.');
      if (version !== this._foreignKeyVersion) return;
      this._foreignKeys = d.references;
      this.updateReferenceCells();
    } catch (e) {
      if (version !== this._foreignKeyVersion) return;
      const error = this.querySelector('[data-foreign-key-error]');
      if (error) {
        error.textContent = 'Foreign-key lookup unavailable: ' + ((e && e.message) || 'Failed to load foreign keys.');
        error.classList.remove('hidden');
      }
    }
  }

  referenceMatches(column, value, row, inferredMatches) {
    if (value === null || value === undefined || !['string', 'number', 'boolean'].includes(typeof value)) return [];
    const name = column.toLowerCase();
    const sameTable = key => key.schemaName === this.schema && key.tableName === this.table;
    const inferred = inferredMatches || (this.isPrimaryKeyColumn(column) ? [] :
      this._primaryKeys.filter(key => !sameTable(key) && key.keyCount === 1 &&
        key.columnName.toLowerCase() === name));
    const foreign = !row ? [] : this._foreignKeys.filter(key =>
      key.columns.some(part => part.sourceColumn.toLowerCase() === name)
    ).map(key => ({
      ...key, kind: 'foreign', values: key.columns.map(part => row[part.sourceColumn]),
    })).filter(key => key.values.every(item => item !== null && item !== undefined &&
      ['string', 'number', 'boolean'].includes(typeof item)));
    return foreign.concat(inferred.filter(key => !foreign.some(fk =>
      fk.schemaName === key.schemaName && fk.tableName === key.tableName && fk.columns.length === 1 &&
      fk.columns[0].targetColumn.toLowerCase() === key.columnName.toLowerCase())));
  }

  isPrimaryKeyColumn(column) {
    const name = column.toLowerCase();
    return this._primaryKeys.some(key => key.schemaName === this.schema && key.tableName === this.table &&
      key.columnName.toLowerCase() === name);
  }

  updatePrimaryKeyIndicators() {
    this.querySelectorAll('[data-primary-key-column]').forEach(icon => {
      icon.hidden = !this.isPrimaryKeyColumn(icon._primaryKeyColumn);
    });
  }

  isForeignKeyColumn(column) {
    const name = column.toLowerCase();
    return this._structColumns.some(col => col.isForeignKey && col.name.toLowerCase() === name);
  }

  updateForeignKeyIndicators() {
    this.querySelectorAll('[data-foreign-key-column]').forEach(icon => {
      icon.hidden = !this.isForeignKeyColumn(icon._foreignKeyColumn);
    });
  }

  resetReferenceChecks() {
    this._referenceCheckVersion++;
    this._referenceCheckCache.clear();
    this.runReferenceChecks();
  }

  runReferenceChecks() {
    while (this._referenceCheckQueue.length && this._referenceChecksRunning < 4) {
      const job = this._referenceCheckQueue.shift();
      if (job.version !== this._referenceCheckVersion) {
        job.resolve([]);
        continue;
      }
      this._referenceChecksRunning++;
      this.findReferenceMatches(job.matches, job.value).then(job.resolve, job.reject).finally(() => {
        this._referenceChecksRunning--;
        this.runReferenceChecks();
      });
    }
  }

  async findReferenceMatches(matches, value) {
    const inferred = matches.filter(key => key.kind !== 'foreign');
    const foreign = matches.filter(key => key.kind === 'foreign');
    const connectionString = this.cs;
    const database = this.database;
    const results = await Promise.all([
      inferred.length ? this.api('matching-primary-keys', { connectionString, database, matches: inferred, value })
        : Promise.resolve({ ok: true, matches: [] }),
      foreign.length ? this.api('foreign-key-lookup', {
        connectionString, database, schema: this.schema, table: this.table,
        matches: foreign.map(key => ({ id: key.id, values: key.values })), includeRow: false,
      }) : Promise.resolve({ ok: true, matches: [] }),
    ]);
    const failed = results.find(result => !result.ok);
    if (failed) throw new Error(failed.error || 'Failed to check matching tables.');
    return results[1].matches.concat(results[0].matches);
  }

  updateReferenceCell(td, row, column, matches) {
    const token = (td._referenceCheckToken || 0) + 1;
    td._referenceCheckToken = token;
    td._referenceMatches = [];
    td.style.textDecoration = '';
    td.title = '';
    if (td._editing) return;
    const value = row[column];
    const candidates = this.referenceMatches(column, value, row, matches);
    if (!candidates.length) return;
    const version = this._referenceCheckVersion;
    const cacheKey = JSON.stringify([candidates.some(key => key.kind !== 'foreign') ? value : null, candidates]);
    let check = this._referenceCheckCache.get(cacheKey);
    if (!check) {
      check = new Promise((resolve, reject) => {
        this._referenceCheckQueue.push({ matches: candidates, value, version, resolve, reject });
        this.runReferenceChecks();
      });
      this._referenceCheckCache.set(cacheKey, check);
    }
    check.then(found => {
      if (version !== this._referenceCheckVersion || token !== td._referenceCheckToken || td._editing) return;
      td._referenceMatches = found;
      if (found.length) {
        td.style.textDecoration = 'underline';
        td.title = 'Ctrl+click to view a related row';
      }
    }).catch(e => {
      if (this._referenceCheckCache.get(cacheKey) === check) this._referenceCheckCache.delete(cacheKey);
      if (version !== this._referenceCheckVersion || token !== td._referenceCheckToken) return;
      const error = this.querySelector('[data-lookup-error]');
      if (error) {
        error.textContent = 'Related-row lookup unavailable: ' + ((e && e.message) || 'Failed to check matching tables.');
        error.classList.remove('hidden');
      }
    });
  }

  updateReferenceCells() {
    const matchesByColumn = new Map();
    this.querySelectorAll('[data-reference-cell]').forEach(td => {
      const { row, column } = td._referenceCellData;
      if (!matchesByColumn.has(column)) matchesByColumn.set(column, this.referenceMatches(column, ''));
      this.updateReferenceCell(td, row, column, matchesByColumn.get(column));
    });
  }

  openReferenceModal(matches, value) {
    const connectionString = this.cs;
    const database = this.database;
    const sourceSchema = this.schema;
    const sourceTable = this.table;
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const box = document.createElement('div');
    box.className = 'modal-box max-w-2xl';
    box.style.maxHeight = '90vh';
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.overflow = 'hidden';
    let closed = false;
    const header = document.createElement('div');
    header.className = 'flex flex-wrap items-center justify-between gap-3 mb-4';
    header.style.flexShrink = '0';
    const title = document.createElement('h3');
    title.className = 'text-lg font-bold min-w-0';
    title.textContent = 'Related row';
    const legend = document.createElement('span');
    legend.className = 'text-warning text-xs';
    legend.textContent = 'Yellow field names are required';
    const filterArea = document.createElement('div');
    filterArea.className = 'shrink-0';
    filterArea.hidden = true;
    const filterInput = document.createElement('input');
    filterInput.type = 'search';
    filterInput.className = 'input input-bordered input-sm w-56';
    filterInput.placeholder = 'Filter properties or values';
    filterInput.setAttribute('aria-label', 'Filter row properties or values');
    filterArea.appendChild(filterInput);
    header.append(title, legend, filterArea);
    box.appendChild(header);

    const content = document.createElement('div');
    content.style.minHeight = '0';
    content.style.overflowY = 'auto';
    let filterRows = [];
    let noFilterResults = null;
    let showRemaining = false;
    let searchIncludesOptional = true;
    const applyRowFilter = () => {
      const term = filterInput.value.trim().toLowerCase();
      let visible = 0;
      filterRows.forEach(item => {
        item.row.hidden = !(item.required || showRemaining || (term && searchIncludesOptional)) ||
          !item.text.includes(term);
        if (!item.row.hidden) visible++;
      });
      if (noFilterResults) noFilterResults.hidden = visible > 0;
    };
    filterInput.addEventListener('input', () => {
      searchIncludesOptional = true;
      applyRowFilter();
    });
    let requestId = 0;
    const load = async (key) => {
      const currentRequest = ++requestId;
      title.textContent = key.row ? 'Matching row - ' : 'Related row - ';
      const tableLink = document.createElement('button');
      tableLink.type = 'button';
      tableLink.className = 'link text-primary';
      tableLink.textContent = key.tableName;
      tableLink.title = 'Open ' + key.schemaName + '.' + key.tableName + ' in a tab';
      tableLink.addEventListener('click', () => {
        if (typeof window.openRelatedTableInTab !== 'function') {
          content.textContent = 'Unable to open the related table in a tab.';
          return;
        }
        try {
          window.openRelatedTableInTab(connectionString, database, key.schemaName, key.tableName, this.tabId);
          dialog.close();
          if (this.onNavigate) this.onNavigate();
        } catch (e) {
          content.textContent = 'Unable to open the related table: ' + ((e && e.message) || 'Navigation failed.');
        }
      });
      title.appendChild(tableLink);
      filterArea.hidden = true;
      filterInput.value = '';
      filterRows = [];
      noFilterResults = null;
      showRemaining = false;
      searchIncludesOptional = true;
      content.textContent = 'Loading row...';
      try {
        const [d, metadata] = await Promise.all([
          key.row ? Promise.resolve({ ok: true, row: key.row }) : key.kind === 'foreign'
            ? this.api('foreign-key-lookup', {
              connectionString, database, schema: sourceSchema, table: sourceTable,
              matches: [{ id: key.id, values: key.values }], includeRow: true,
            })
            : this.api('primary-key-row', {
              connectionString, database, schema: key.schemaName,
              table: key.tableName, column: key.columnName, value,
            }),
          this.api('columns', { connectionString, database, schema: key.schemaName, table: key.tableName }),
        ]);
        if (closed || currentRequest !== requestId) return;
        if (!d.ok) throw new Error(d.error || 'Failed to load row.');
        if (!metadata.ok) throw new Error(metadata.error || 'Failed to load column metadata.');
        content.innerHTML = '';
        if (!d.row) { content.textContent = 'No matching row found.'; return; }
        const table = document.createElement('table');
        table.className = 'table table-zebra table-sm';
        const body = document.createElement('tbody');
        const entries = Object.entries(d.row);
        const nullable = Array.isArray(metadata.columns)
          ? this.nullableColumns(entries.map(([column]) => column), metadata.columns) : null;
        if (!nullable) throw new Error('Column nullability metadata is unavailable.');
        entries.forEach(([column, cellValue]) => {
          const tr = document.createElement('tr');
          const th = document.createElement('th');
          const td = document.createElement('td');
          th.textContent = column;
          td.textContent = cellValue === null ? 'NULL' :
            (typeof cellValue === 'object' ? JSON.stringify(cellValue) : String(cellValue));
          if (nullable.has(column)) {
            [th, td].forEach(cell => {
              cell.style.fontStyle = 'italic';
              cell.style.fontSize = '90%';
            });
          } else {
            th.className = 'text-warning';
          }
          tr.append(th, td);
          body.appendChild(tr);
          // The searched column stays visible even when it is optional.
          const matched = !!key.row && column === key.columnName;
          if (matched) td.className = 'text-info font-bold';
          filterRows.push({ row: tr, required: matched || !nullable.has(column),
            text: (column + '\n' + td.textContent).toLowerCase() });
        });
        table.appendChild(body);
        content.appendChild(table);
        filterArea.hidden = entries.length <= 20;
        if (!filterArea.hidden) {
          noFilterResults = document.createElement('p');
          noFilterResults.className = 'text-base-content/60';
          noFilterResults.textContent = 'No matching properties or values.';
          noFilterResults.hidden = true;
          content.appendChild(noFilterResults);
        }
        const optional = nullable.size - (key.row && nullable.has(key.columnName) ? 1 : 0);
        if (optional) {
          const showOptionalText = 'Show rest of ' + (optional > 1 ? optional + ' ' : '') + 'optional columns';
          const showButton = document.createElement('button');
          showButton.type = 'button';
          showButton.className = 'link text-primary mt-3';
          showButton.style.opacity = '0.8';
          showButton.textContent = showOptionalText;
          showButton.setAttribute('aria-expanded', 'false');
          showButton.addEventListener('click', () => {
            showRemaining = !showRemaining;
            if (!showRemaining) searchIncludesOptional = false;
            showButton.textContent = showRemaining ? 'Show required columns only' : showOptionalText;
            showButton.setAttribute('aria-expanded', String(showRemaining));
            applyRowFilter();
          });
          content.appendChild(showButton);
        }
        applyRowFilter();
      } catch (e) {
        if (closed || currentRequest !== requestId) return;
        content.textContent = 'Failed to load row: ' + ((e && e.message) || 'Request failed.');
      }
    };

    const chooser = document.createElement('div');
    chooser.className = 'flex items-center gap-2 mb-3';
    chooser.style.flexShrink = '0';
    chooser.hidden = true;
    const select = document.createElement('select');
    select.className = 'select select-bordered select-sm flex-1 min-w-0';
    let available = [];
    let confirmed = false;
    select.addEventListener('change', () => {
      if (confirmed) load(available[Number(select.value)]);
    });
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-sm shrink-0';
    button.textContent = 'Load';
    button.addEventListener('click', () => {
      confirmed = true;
      load(available[Number(select.value)]);
    });
    chooser.append(select, button);
    box.appendChild(chooser);
    content.textContent = 'Checking matching tables...';
    box.appendChild(content);
    dialog.appendChild(box);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = '<button>close</button>';
    dialog.appendChild(backdrop);
    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => { closed = true; dialog.remove(); });
    dialog.showModal();
    if (matches.length === 1 && matches[0].row) {
      load(matches[0]);
      return;
    }
    const inferred = matches.filter(key => key.kind !== 'foreign');
    const foreign = matches.filter(key => key.kind === 'foreign');
    Promise.all([
      inferred.length ? this.api('matching-primary-keys', { connectionString, database, matches: inferred, value })
        : Promise.resolve({ ok: true, matches: [] }),
      foreign.length ? this.api('foreign-key-lookup', {
        connectionString, database, schema: sourceSchema, table: sourceTable,
        matches: foreign.map(key => ({ id: key.id, values: key.values })), includeRow: false,
      }) : Promise.resolve({ ok: true, matches: [] }),
    ])
      .then(results => {
        if (closed) return;
        const failed = results.find(result => !result.ok);
        if (failed) throw new Error(failed.error || 'Failed to check matching tables.');
        available = results[1].matches.concat(results[0].matches);
        if (!available.length) {
          content.textContent = 'No matching rows found.';
        } else if (available.length === 1) {
          load(available[0]);
        } else {
          available.forEach((key, index) => {
            const option = document.createElement('option');
            option.value = String(index);
            const duplicate = available.filter(item => item.schemaName === key.schemaName && item.tableName === key.tableName).length > 1;
            option.textContent = key.schemaName + '.' + key.tableName + (duplicate && key.kind === 'foreign'
              ? ' (' + key.columns.map(part => part.sourceColumn + ' → ' + part.targetColumn).join(', ') + ')' : '');
            select.appendChild(option);
          });
          chooser.hidden = false;
          content.textContent = 'Choose a table to view the matching row.';
        }
      })
      .catch(e => {
        if (!closed) content.textContent = 'Failed to check matching tables: ' + ((e && e.message) || 'Request failed.');
      });
  }

  async loadData() {
    const target = this.results();
    if (!target) return;
    this.resetReferenceChecks();
    this.loadSelection();
    this._lastCheckedIndex = null;
    this.info(target, 'Loading data…');
    const d = await this.api('data', {
      connectionString: this.cs,
      database: this.database,
      schema: this.schema,
      table: this.table,
      page: this.page,
      pageSize: this.pageSize,
      search: this.search,
      fuzzy: this.fuzzy,
      caseSensitive: this.caseSensitive,
      exact: this.exact,
      columnFilters: this._colFilters,
      sortColumn: this._sortCol || '',
      sortDir: this._sortDir === -1 ? 'desc' : 'asc',
    });
    if (!d.ok) { this.error(target, d.error); return; }
    this.applyEmptyDataTab(d.rows && d.rows.length ? true : false);
    this.renderData(target, d);
  }

  // Removes the Data tab entirely if the table has no rows, switching to the
  // next available tab if needed. Skipped while a search or column filter is
  // active so empty filtered results don't hide (and lock away) the tab.
  applyEmptyDataTab(hasRows) {
    if (this.search) return;
    if (Object.values(this._colFilters).some(v => v)) return;
    const input = this.querySelector('input[data-tab="Data"]');
    const panelEl = this.querySelector('[data-tabpanel="Data"]');
    if (hasRows || !input) return;
    const wasActive = input.checked;
    input.remove();
    if (panelEl) panelEl.remove();
    if (wasActive) {
      const next = this.querySelector('input[role="tab"]');
      if (next) {
        next.checked = true;
        next.dispatchEvent(new Event('change'));
      }
    }
    if (window.updateCrumbActions) window.updateCrumbActions();
  }

  renderData(target, d) {
    if (this._jsonEditor) { this._jsonEditor.destroy(); this._jsonEditor = null; }
    this._lastData = d;
    target.innerHTML = '';

    if (!d.rows.length) {
      this.emptyData(target);
      return;
    }

    // Keep the chooser available for every table so the default can be changed.
    const colSlot = this.querySelector('[data-colslot]');
    if (colSlot) {
      colSlot.innerHTML = '';
      this._syncColumnChooser = null;
      if (d.columns.length) colSlot.appendChild(this.columnChooser(this.results(), d));
    }

    const visible = d.columns.filter(c => !this.hiddenColumns.has(c));

    const top = this.pagination(d, 'top'); top.classList.add('shrink-0');
    target.appendChild(top);
    if (this.dataView === 'json') {
      this.renderJson(target, d, visible);
    } else {
      this.renderTable(target, d, visible);
    }
    const bottom = this.pagination(d, 'bottom'); bottom.classList.add('shrink-0');
    target.appendChild(bottom);
    window.pinScrollAreas(this);
  }

  // Re-renders only the results body (table/JSON + pagination) using the last
  // fetched data, leaving the toolbar and column chooser DOM untouched. Used on
  // column visibility toggles so the dropdown stays open and keeps its scroll.
  renderResults() {
    const d = this._lastData;
    const target = this.results();
    if (!d || !target) return;
    this.saveTableState();
    if (this._jsonEditor) { this._jsonEditor.destroy(); this._jsonEditor = null; }
    target.innerHTML = '';

    if (!d.rows.length) {
      this.emptyData(target);
      return;
    }

    const visible = d.columns.filter(c => !this.hiddenColumns.has(c));
    const top = this.pagination(d, 'top'); top.classList.add('shrink-0');
    target.appendChild(top);
    if (this.dataView === 'json') {
      this.renderJson(target, d, visible);
    } else {
      this.renderTable(target, d, visible);
    }
    const bottom = this.pagination(d, 'bottom'); bottom.classList.add('shrink-0');
    target.appendChild(bottom);
    window.pinScrollAreas(this);
  }

  renderTable(target, d, visible) {
    const wrap = document.createElement('div');
    wrap.className = 'overflow-auto min-h-0 flex-1';
    const table = document.createElement('table');
    table.className = 'table table-zebra table-sm';

    const thead = document.createElement('thead');
    thead.className = 'sticky top-0 z-10 bg-base-100';
    const htr = document.createElement('tr');
    const filtered = (c) => !!this._colFilters[c];
    // Leading selection column: a "select all rows on this page" checkbox.
    const selTh = document.createElement('th');
    selTh.className = 'w-8';
    const selAll = document.createElement('input');
    selAll.type = 'checkbox';
    selAll.className = 'checkbox checkbox-sm';
    selAll.title = 'Select all rows on this page (for deletion)';
    selAll.addEventListener('change', () => {
      d.rows.forEach(r => {
        const k = this.rowKey(r);
        if (selAll.checked) this._selectedKeys.add(k); else this._selectedKeys.delete(k);
      });
      this.saveSelection();
      tbody.querySelectorAll('input.row-select').forEach((cb) => { cb.checked = selAll.checked; });
      this.updateClearSelectionButtons();
    });
    selTh.appendChild(selAll);
    htr.appendChild(selTh);
    visible.forEach(c => {
      const th = document.createElement('th');
      if (filtered(c)) th.classList.add('filter-col', 'filter-col-top');
      this.renderHeaderLabel(th, c);
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    const matchesByColumn = new Map(visible.map(column => [column, this.referenceMatches(column, '')]));
    const tbody = document.createElement('tbody');
    const rowChecks = [];
    const allSelected = () => d.rows.every(r => this._selectedKeys.has(this.rowKey(r)));
    // Duplicates whose source row isn't on this page are shown at the top.
    const pageKeys = new Set(d.rows.map(r => this.rowKey(r)));
    this._pendingRows.filter(p => !pageKeys.has(p.afterKey))
      .forEach(p => tbody.appendChild(this.pendingRowEl(p, visible)));
    d.rows.forEach((row, i) => {
      const key = this.rowKey(row);
      const tr = document.createElement('tr');
      const selTd = document.createElement('td');
      selTd.className = 'w-8';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'checkbox checkbox-sm row-select';
      cb.checked = this._selectedKeys.has(key);
      cb.addEventListener('change', () => {
        if (cb.checked) this._selectedKeys.add(key); else this._selectedKeys.delete(key);
        this.saveSelection();
        selAll.checked = allSelected();
        this.updateClearSelectionButtons();
      });
      // Shift-click selects the range between the last-clicked checkbox and this one.
      cb.addEventListener('click', (e) => {
        if (e.shiftKey && this._lastCheckedIndex != null && this._lastCheckedIndex !== i) {
          const lo = Math.min(this._lastCheckedIndex, i);
          const hi = Math.max(this._lastCheckedIndex, i);
          for (let k = lo; k <= hi; k++) {
            const rc = rowChecks[k];
            if (!rc) continue;
            rc.cb.checked = cb.checked;
            if (cb.checked) this._selectedKeys.add(rc.key); else this._selectedKeys.delete(rc.key);
          }
          this.saveSelection();
          selAll.checked = allSelected();
          this.updateClearSelectionButtons();
        }
        this._lastCheckedIndex = i;
      });
      rowChecks.push({ cb, row, key });
      selTd.appendChild(cb);
      tr.appendChild(selTd);
      tr.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.showRowContextMenu(e, row);
      });
      visible.forEach(c => {
        const td = document.createElement('td');
        td.className = 'max-w-xs break-words whitespace-normal' +
          (filtered(c) ? ' filter-col' + (i === d.rows.length - 1 ? ' filter-col-bottom' : '') : '');
        this.renderCell(td, row[c]);
        td.setAttribute('data-reference-cell', '');
        td._referenceCellData = { row, column: c };
        this.updateReferenceCell(td, row, c, matchesByColumn.get(c));
        td.addEventListener('click', (e) => {
          if (!e.ctrlKey || td._editing || e.detail > 1) return;
          const matches = td._referenceMatches;
          if (!matches.length) return;
          e.preventDefault();
          this.openReferenceModal(matches, row[c]);
        });
        td.addEventListener('dblclick', (e) => {
          if (!e.ctrlKey || !td._referenceMatches.length) this.beginCellEdit(td, row, c);
        });
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
      this._pendingRows.filter(p => p.afterKey === key)
        .forEach(p => tbody.appendChild(this.pendingRowEl(p, visible)));
    });
    selAll.checked = d.rows.length > 0 && allSelected();
    table.appendChild(tbody);
    wrap.appendChild(table);
    target.appendChild(wrap);
    if (window.enableCellCrosshair) window.enableCellCrosshair(table);
  }

  // Quotes a SQL Server / SQLite identifier by wrapping it in [ ] and escaping
  // any embedded closing bracket.
  _qid(name) { return '[' + String(name).replace(/]/g, ']]') + ']'; }

  // Formats a JS value as a SQL literal for the given column type.
  _sqlLiteral(value, sqlType) {
    if (value === null || value === undefined || value === '') return 'NULL';
    const t = String(sqlType || '').toLowerCase();
    if (t === 'bit') return (value === '0' || value === 0 || value === false) ? '0' : '1';
    const numeric = ['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric',
      'float', 'real', 'money', 'smallmoney'];
    if (numeric.includes(t) && value !== '' && !isNaN(Number(value))) return String(Number(value));
    return "'" + String(value).replace(/'/g, "''") + "'";
  }

  // Loads (and caches) the column type + primary-key metadata used to build a
  // single-cell UPDATE statement.
  async ensureEditMeta() {
    if (this._editMeta) return this._editMeta;
    const colByName = {};
    try {
      const d = await this.api('edit-meta', {
        connectionString: this.cs, database: this.database,
        schema: this.schema, table: this.table,
      });
      if (d.ok) (d.columns || []).forEach(c => { colByName[c.name] = c; });
    } catch (e) { /* fall back to no metadata */ }
    this._editMeta = { colByName };
    return this._editMeta;
  }

  // Builds an UPDATE for a single edited cell. The WHERE clause uses the table's
  // primary-key columns when known, otherwise every original column value.
  async buildCellUpdateSql(row, col, newVal) {
    const { colByName } = await this.ensureEditMeta();
    const pkCols = Object.values(colByName).filter(c => c.isPrimaryKey).map(c => c.name);
    const whereCols = (pkCols.length ? pkCols : Object.keys(row)).filter(wc => wc in row);
    const setVal = newVal === '' ? null : newVal;
    const setClause = this._qid(col) + ' = ' + this._sqlLiteral(setVal, (colByName[col] || {}).type);
    const whereClause = whereCols.map(wc => {
      const wv = row[wc];
      if (wv === null || wv === undefined) return this._qid(wc) + ' IS NULL';
      return this._qid(wc) + ' = ' + this._sqlLiteral(wv, (colByName[wc] || {}).type);
    }).join(' AND ');
    return 'UPDATE ' + this._qid(this.schema) + '.' + this._qid(this.table) +
      ' SET ' + setClause + ' WHERE ' + whereClause + ';';
  }

  // Turns a data cell into an inline editor: a text input flanked by a green
  // confirm (Enter) and a red cancel (Esc) button. Confirm persists the change
  // with an UPDATE; cancel restores the original value.
  beginCellEdit(td, row, col) {
    if (td._editing) return;
    td._editing = true;
    this.updateReferenceCell(td, row, col);
    const original = row[col] === null || row[col] === undefined ? '' : String(row[col]);

    td.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'flex items-center gap-1';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'input input-xs input-bordered grow min-w-24';
    input.value = original;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'btn btn-xs btn-square btn-success';
    ok.title = 'Confirm (Enter)';
    ok.innerHTML = '<i data-lucide="check" class="size-3"></i>';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-xs btn-square btn-error';
    cancel.title = 'Cancel (Esc)';
    cancel.innerHTML = '<i data-lucide="x" class="size-3"></i>';

    const restore = () => {
      td._editing = false;
      this.renderCell(td, row[col]);
      this.updateReferenceCells();
    };
    const doCancel = () => restore();
    const doCommit = async () => {
      const newVal = input.value;
      if (newVal === original) { doCancel(); return; }
      ok.disabled = cancel.disabled = input.disabled = true;
      try {
        const sql = await this.buildCellUpdateSql(row, col, newVal);
        const res = await this.api('query', { connectionString: this.cs, database: this.database, sql });
        if (!res.ok) throw new Error(res.error || 'Update failed');
        const affected = Array.isArray(res.rowsAffected) ? res.rowsAffected.reduce((a, b) => a + b, 0) : null;
        if (affected === 0) throw new Error('No rows matched (table needs a primary key).');
        const oldKey = this.rowKey(row);
        row[col] = newVal === '' ? null : newVal;
        this.resetReferenceChecks();
        this.rekeySelection(oldKey, row);
        restore();
      } catch (e) {
        ok.disabled = cancel.disabled = input.disabled = false;
        input.classList.add('input-error');
        input.title = (e && e.message) || 'Update failed';
        input.focus();
      }
    };

    ok.addEventListener('click', doCommit);
    cancel.addEventListener('click', doCancel);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doCommit(); }
      else if (e.key === 'Escape') { e.preventDefault(); doCancel(); }
    });

    wrap.append(input, ok, cancel);
    td.appendChild(wrap);
    if (window.lucide) window.lucide.createIcons({ root: wrap });
    input.focus();
    input.select();
  }

  // Stable identity for a row, used to persist the selection across reloads.
  rowKey(row) { return JSON.stringify(row); }
  rowFromKey(key) { try { return JSON.parse(key); } catch (e) { return null; } }

  selectionStorageKey() {
    return this.storeKey('sql-explorer-selection:' + this.database + '.' + this.schema + '.' + this.table);
  }

  loadSelection() {
    try {
      const raw = localStorage.getItem(this.selectionStorageKey());
      const arr = raw ? JSON.parse(raw) : [];
      this._selectedKeys = new Set(Array.isArray(arr) ? arr : []);
    } catch (e) { this._selectedKeys = new Set(); }
  }

  saveSelection() {
    try { localStorage.setItem(this.selectionStorageKey(), JSON.stringify([...this._selectedKeys])); } catch (e) { /* ignore */ }
  }

  // Row keys are value-based, so an edited row must move to its new key to stay selected.
  rekeySelection(oldKey, row) {
    if (!this._selectedKeys.delete(oldKey)) return;
    this._selectedKeys.add(this.rowKey(row));
    this.saveSelection();
  }

  // Shows/hides the pagination "Clear selections" buttons based on the current
  // selection so they track checkbox changes without a full re-render.
  updateClearSelectionButtons() {
    const on = !!(this._selectedKeys && this._selectedKeys.size);
    const panel = this.panel('data');
    if (!panel) return;
    panel.querySelectorAll('[data-clear-sel]').forEach(btn => btn.classList.toggle('hidden', !on));
  }

  // Floating right-click menu for a row: Edit (open the row in a modal) and
  // Delete (confirm, then remove the selected rows or this row).
  showRowContextMenu(evt, row) {
    this.closeRowContextMenu();
    const menu = document.createElement('ul');
    menu.className = 'menu menu-sm bg-base-100 rounded-box shadow-lg border border-base-300 absolute z-50 w-40';
    menu.style.top = evt.clientY + 'px';
    menu.style.left = evt.clientX + 'px';

    const item = (iconName, label, onClick, cls, disabled) => {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = (cls ? cls + ' ' : '') + (disabled ? 'menu-disabled opacity-50 pointer-events-none' : '');
      a.innerHTML = '<i data-lucide="' + iconName + '" class="size-4"></i>' + label;
      if (!disabled) a.addEventListener('click', () => { this.closeRowContextMenu(); onClick(); });
      li.appendChild(a);
      return li;
    };

    const selectedKeys = [...this._selectedKeys];
    // Delete covers the whole selection only when the clicked row is part of it.
    const useSelection = selectedKeys.length > 1 && this._selectedKeys.has(this.rowKey(row));
    // Edit/Duplicate always act on the right-clicked row.
    menu.appendChild(item('pencil', 'Edit', () => this.openRowEditModal(row)));
    menu.appendChild(item('copy', 'Duplicate', () => this.duplicateRow(row)));
    const delRows = useSelection ? selectedKeys.map(k => this.rowFromKey(k)).filter(Boolean) : [row];
    const delLabel = useSelection ? 'Delete ' + selectedKeys.length + ' selected rows' : 'Delete';
    menu.appendChild(item('trash', delLabel, () => this.openDeleteModal(delRows), 'text-error'));

    document.body.appendChild(menu);
    this._rowMenu = menu;
    if (window.lucide) window.lucide.createIcons({ root: menu });

    // Keep the menu within the viewport.
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth) menu.style.left = (window.innerWidth - r.width - 4) + 'px';
    if (r.bottom > window.innerHeight) menu.style.top = (window.innerHeight - r.height - 4) + 'px';

    this._onMenuDismiss = (e) => { if (!menu.contains(e.target)) this.closeRowContextMenu(); };
    setTimeout(() => {
      document.addEventListener('mousedown', this._onMenuDismiss);
      document.addEventListener('keydown', this._onMenuKey = (e) => { if (e.key === 'Escape') this.closeRowContextMenu(); });
    }, 0);
  }

  closeRowContextMenu() {
    if (this._rowMenu) { this._rowMenu.remove(); this._rowMenu = null; }
    if (this._onMenuDismiss) { document.removeEventListener('mousedown', this._onMenuDismiss); this._onMenuDismiss = null; }
    if (this._onMenuKey) { document.removeEventListener('keydown', this._onMenuKey); this._onMenuKey = null; }
  }

  // Queues an unsaved copy of a row; it is only inserted when Save is clicked.
  async duplicateRow(row) {
    await this.ensureEditMeta();
    const values = {};
    Object.keys(row).forEach(c => { values[c] = row[c] === null || row[c] === undefined ? '' : String(row[c]); });
    // Only one unsaved duplicate at a time: a new one replaces any pending row.
    this._pendingRows = [{ afterKey: this.rowKey(row), values }];
    this._pendingError = '';
    this.renderResults();
    const p = this._pendingRows[this._pendingRows.length - 1];
    const tr = [...this.querySelectorAll('tr[data-pending]')].find(t => t._pending === p);
    const first = tr && tr.querySelector('input:not(:disabled), textarea:not(:disabled)');
    if (first) first.focus();
  }

  // Editable row of inputs for a pending duplicate; edits are kept in `p.values`.
  pendingRowEl(p, visible) {
    const colByName = (this._editMeta && this._editMeta.colByName) || {};
    const tr = document.createElement('tr');
    tr.className = 'bg-primary/10';
    // Outline (not border) because table rows ignore borders under border-collapse.
    tr.style.outline = '2px dashed var(--color-warning, #eab308)';
    tr.style.outlineOffset = '-2px';
    tr.setAttribute('data-pending', '');
    tr._pending = p;
    const ctl = document.createElement('td');
    ctl.className = 'w-8';
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn btn-xs btn-square btn-ghost text-error';
    rm.title = 'Discard this new row';
    rm.innerHTML = '<i data-lucide="x" class="size-3"></i>';
    const discard = () => {
      this._pendingRows = this._pendingRows.filter(x => x !== p);
      if (!this._pendingRows.length) this._pendingError = '';
      this.renderResults();
    };
    rm.addEventListener('click', discard);
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); discard(); }
    });
    ctl.appendChild(rm);
    tr.appendChild(ctl);
    visible.forEach(c => {
      const td = document.createElement('td');
      const long = String(p.values[c] || '').length > 60;
      const inp = document.createElement(long ? 'textarea' : 'input');
      if (long) {
        inp.className = 'textarea textarea-xs w-full min-w-64 leading-snug';
        inp.rows = Math.min(6, Math.ceil(p.values[c].length / 40));
      } else {
        inp.type = 'text';
        inp.className = 'input input-xs input-bordered w-full min-w-24';
      }
      if ((colByName[c] || {}).isGenerated) {
        inp.disabled = true;
        inp.placeholder = 'auto';
      } else {
        inp.value = p.values[c];
        inp.addEventListener('input', () => { p.values[c] = inp.value; });
      }
      td.appendChild(inp);
      tr.appendChild(td);
    });
    if (window.lucide) window.lucide.createIcons({ root: tr });
    return tr;
  }

  // Inserts the pending duplicates one by one (generated columns are left to the
  // database); stops at the first failure so already-saved rows aren't re-sent.
  async savePendingRows() {
    if (!this._pendingRows.length) return;
    const { colByName } = await this.ensureEditMeta();
    const target = this._qid(this.schema) + '.' + this._qid(this.table);
    this.querySelectorAll('[data-save-pending]').forEach(b => { b.disabled = true; });
    this._pendingError = '';
    while (this._pendingRows.length) {
      const p = this._pendingRows[0];
      const cols = Object.keys(p.values).filter(c => !(colByName[c] || {}).isGenerated);
      const sql = cols.length
        ? 'INSERT INTO ' + target + ' (' + cols.map(c => this._qid(c)).join(', ') + ') VALUES (' +
          cols.map(c => this._sqlLiteral(p.values[c] === '' ? null : p.values[c], (colByName[c] || {}).type)).join(', ') + ');'
        : 'INSERT INTO ' + target + ' DEFAULT VALUES;';
      const res = await this.api('query', { connectionString: this.cs, database: this.database, sql });
      if (!res.ok) { this._pendingError = res.error || 'Insert failed'; break; }
      this._pendingRows.shift();
    }
    if (this._pendingError) this.renderResults();
    else this.loadData();
  }

  // Opens a modal to edit every column of a row; Save runs an UPDATE for the
  // changed columns and reloads the data.
  async openRowEditModal(row) {
    const { colByName } = await this.ensureEditMeta();
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const box = document.createElement('div');
    box.className = 'modal-box max-w-2xl';
    const title = document.createElement('h3');
    title.className = 'text-lg font-bold mb-4';
    title.textContent = 'Edit row — ' + this.table;
    box.appendChild(title);

    const form = document.createElement('div');
    form.className = 'grid grid-cols-1 gap-3';
    const inputs = {};
    Object.keys(row).forEach(col => {
      const meta = colByName[col];
      const type = meta ? meta.type : '';
      const field = document.createElement('label');
      field.className = 'form-control w-full';
      const lbl = document.createElement('div');
      lbl.className = 'label py-1';
      const lblText = document.createElement('span');
      lblText.className = 'label-text font-medium';
      lblText.textContent = col + (type ? ' (' + type + ')' : '') + (meta && meta.isPrimaryKey ? ' • PK' : '');
      lbl.appendChild(lblText);
      field.appendChild(lbl);
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'input input-bordered input-sm w-full';
      inp.value = row[col] === null || row[col] === undefined ? '' : String(row[col]);
      field.appendChild(inp);
      inputs[col] = inp;
      form.appendChild(field);
    });
    box.appendChild(form);

    const errBox = document.createElement('div');
    errBox.className = 'alert alert-error alert-soft mt-3 hidden';
    box.appendChild(errBox);

    const action = document.createElement('div');
    action.className = 'modal-action';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'btn btn-primary';
    save.textContent = 'Save';
    save.addEventListener('click', async () => {
      const newValues = {};
      Object.keys(inputs).forEach(col => { newValues[col] = inputs[col].value; });
      const sql = await this.buildRowUpdateSql(row, newValues);
      if (!sql) { dialog.close(); return; } // nothing changed
      save.disabled = cancel.disabled = true;
      const res = await this.api('query', { connectionString: this.cs, database: this.database, sql });
      if (res.ok) {
        const oldKey = this.rowKey(row);
        Object.keys(inputs).forEach(col => { row[col] = inputs[col].value === '' ? null : inputs[col].value; });
        this.rekeySelection(oldKey, row);
        dialog.close();
        this.loadData();
      } else {
        save.disabled = cancel.disabled = false;
        errBox.textContent = res.error || 'Update failed';
        errBox.classList.remove('hidden');
      }
    });
    action.append(cancel, save);
    box.appendChild(action);

    dialog.appendChild(box);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = '<button>close</button>';
    dialog.appendChild(backdrop);
    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  }

  // Builds an UPDATE for the columns that actually changed. WHERE uses the
  // primary key when known, otherwise every original column value.
  async buildRowUpdateSql(row, newValues) {
    const { colByName } = await this.ensureEditMeta();
    const pkCols = Object.values(colByName).filter(c => c.isPrimaryKey).map(c => c.name);
    const whereCols = (pkCols.length ? pkCols : Object.keys(row)).filter(wc => wc in row);
    const orig = (v) => (v === null || v === undefined ? '' : String(v));
    const changed = Object.keys(newValues).filter(c => orig(row[c]) !== newValues[c]);
    if (!changed.length) return '';
    const setClause = changed.map(c =>
      this._qid(c) + ' = ' + this._sqlLiteral(newValues[c] === '' ? null : newValues[c], (colByName[c] || {}).type)
    ).join(', ');
    const whereClause = whereCols.map(wc => {
      const wv = row[wc];
      if (wv === null || wv === undefined) return this._qid(wc) + ' IS NULL';
      return this._qid(wc) + ' = ' + this._sqlLiteral(wv, (colByName[wc] || {}).type);
    }).join(' AND ');
    return 'UPDATE ' + this._qid(this.schema) + '.' + this._qid(this.table) +
      ' SET ' + setClause + ' WHERE ' + whereClause + ';';
  }

  // Builds one DELETE statement per row, matched by primary key (or all
  // original column values when the table has no primary key).
  async buildDeleteSql(rows) {
    const { colByName } = await this.ensureEditMeta();
    const pkCols = Object.values(colByName).filter(c => c.isPrimaryKey).map(c => c.name);
    return rows.map(row => {
      const whereCols = (pkCols.length ? pkCols : Object.keys(row)).filter(wc => wc in row);
      const whereClause = whereCols.map(wc => {
        const wv = row[wc];
        if (wv === null || wv === undefined) return this._qid(wc) + ' IS NULL';
        return this._qid(wc) + ' = ' + this._sqlLiteral(wv, (colByName[wc] || {}).type);
      }).join(' AND ');
      return 'DELETE FROM ' + this._qid(this.schema) + '.' + this._qid(this.table) + ' WHERE ' + whereClause + ';';
    }).join('\n');
  }

  // Confirms deletion of the given rows, then runs the DELETE(s) and reloads.
  async openDeleteModal(rows) {
    if (!rows || !rows.length) return;
    const sql = await this.buildDeleteSql(rows);
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const box = document.createElement('div');
    box.className = 'modal-box';
    const title = document.createElement('h3');
    title.className = 'text-lg font-bold text-error flex items-center gap-2';
    title.innerHTML = '<i data-lucide="trash" class="size-5"></i>Delete ' + rows.length + (rows.length > 1 ? ' rows' : ' row');
    box.appendChild(title);
    const msg = document.createElement('p');
    msg.className = 'py-4';
    msg.textContent = 'This permanently deletes ' + rows.length + (rows.length > 1 ? ' rows' : ' row') +
      ' from ' + this.table + '. This cannot be undone. Continue?';
    box.appendChild(msg);
    const pre = document.createElement('pre');
    pre.className = 'rounded-lg bg-base-200 p-2 text-xs overflow-auto font-mono max-h-48';
    pre.textContent = sql;
    box.appendChild(pre);
    const errBox = document.createElement('div');
    errBox.className = 'alert alert-error alert-soft mt-3 hidden';
    box.appendChild(errBox);

    const action = document.createElement('div');
    action.className = 'modal-action';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-error';
    del.innerHTML = '<i data-lucide="trash" class="size-4"></i>Delete';
    del.addEventListener('click', async () => {
      del.disabled = cancel.disabled = true;
      const res = await this.api('query', { connectionString: this.cs, database: this.database, sql });
      if (res.ok) {
        this._selectedKeys = new Set();
        this.saveSelection();
        dialog.close();
        this.loadData();
      } else {
        del.disabled = cancel.disabled = false;
        errBox.textContent = res.error || 'Delete failed';
        errBox.classList.remove('hidden');
      }
    });
    action.append(cancel, del);
    box.appendChild(action);

    dialog.appendChild(box);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = '<button>close</button>';
    dialog.appendChild(backdrop);
    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    if (window.lucide) window.lucide.createIcons({ root: box });
    dialog.showModal();
  }

  // Returns true when the given Data-tab column is numeric or date-typed, so
  // its filter accepts comparison operators (=, >, <, >=, <=, !).
  isOperatorColumn(c) {
    const NUM = new Set(['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric',
      'float', 'real', 'money', 'smallmoney', 'bit']);
    const DATE = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset', 'time']);
    const col = (this._structColumns || []).find(x => x.name === c);
    if (!col) return false;
    const t = String(col.type || '').toLowerCase();
    return NUM.has(t) || DATE.has(t);
  }

  // Column header in label mode: the column name plus a filter toggle icon.
  // The icon is tinted when a filter is active for the column.
  renderHeaderLabel(th, c) {
    th.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'flex items-center justify-between gap-2';
    const label = document.createElement('span');
    label.className = 'inline-flex cursor-pointer select-none items-center gap-1';
    label.title = 'Sort by ' + c;
    const keyIcon = document.createElement('span');
    keyIcon.setAttribute('data-primary-key-column', '');
    keyIcon.setAttribute('aria-label', 'Primary key');
    keyIcon._primaryKeyColumn = c;
    keyIcon.className = 'text-warning';
    keyIcon.title = 'Primary key';
    keyIcon.hidden = !this.isPrimaryKeyColumn(c);
    keyIcon.innerHTML = '<i data-lucide="key-round" class="size-3.5"></i>';
    const foreignKeyIcon = document.createElement('span');
    foreignKeyIcon.setAttribute('data-foreign-key-column', '');
    foreignKeyIcon.setAttribute('aria-label', 'Foreign key');
    foreignKeyIcon._foreignKeyColumn = c;
    foreignKeyIcon.style.color = '#06b6d4';
    foreignKeyIcon.title = 'Foreign key';
    foreignKeyIcon.hidden = !this.isForeignKeyColumn(c);
    foreignKeyIcon.innerHTML = '<i data-lucide="key-round" class="size-3.5"></i>';
    const name = document.createElement('span');
    name.textContent = c;
    const arrow = document.createElement('span');
    arrow.className = 'text-base-content/40 text-xs';
    arrow.textContent = this._sortCol === c ? (this._sortDir === 1 ? '\u25b2' : '\u25bc') : '';
    label.append(keyIcon, foreignKeyIcon, name, arrow);
    label.addEventListener('click', () => {
      if (this._sortCol === c) this._sortDir = -this._sortDir;
      else { this._sortCol = c; this._sortDir = 1; }
      this.saveTableState();
      this.page = 1;
      this.loadData();
    });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-xs btn-square';
    const active = !!this._colFilters[c];
    btn.title = active ? ('Filter: ' + this.describeFilter(this._colFilters[c])) : 'Filter this column';
    btn.innerHTML = '<i data-lucide="filter" class="size-3' + (active ? ' text-primary' : '') + '"></i>';
    btn.addEventListener('click', () => this.renderHeaderInput(th, c));
    const right = document.createElement('div');
    right.className = 'flex items-center gap-1';
    right.appendChild(window.makeCopyButton(c, 'Copy column name'));
    if (active) {
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'btn btn-ghost btn-xs btn-square';
      clr.title = 'Clear filter';
      clr.innerHTML = '<i data-lucide="filter-x" class="size-3 text-error"></i>';
      clr.addEventListener('click', () => { delete this._colFilters[c]; this.saveTableState(); this.page = 1; this.loadData(); });
      right.appendChild(clr);
    } else {
      right.appendChild(btn);
    }
    const left = document.createElement('div');
    left.className = 'flex items-center gap-2 min-w-0';
    left.appendChild(label);
    if (active) {
      const badge = document.createElement('span');
      badge.className = 'badge badge-warning badge-sm cursor-pointer whitespace-nowrap max-w-48 truncate';
      badge.textContent = this.describeFilter(this._colFilters[c]);
      badge.title = 'Filter: ' + badge.textContent + ' (click to edit)';
      badge.addEventListener('click', () => this.renderHeaderInput(th, c));
      left.appendChild(badge);
    }
    box.append(left, right);
    th.appendChild(box);
    if (window.lucide) window.lucide.createIcons({ root: th });
  }

  // Human-readable form of a stored column filter (special tokens for string columns).
  describeFilter(v) {
    if (v === '{empty}') return 'is empty';
    if (v === '{notempty}') return 'is not empty';
    if (v === '{null}') return 'is NULL';
    const neq = String(v).match(/^(?:!=|<>|!)\s*(.*)$/);
    return neq ? 'not equal to "' + neq[1] + '"' : String(v);
  }

  // Column header in input mode: a text field to type a filter value plus an X
  // to cancel. Enter applies the filter; X (or Escape) exits, clearing any
  // active filter for the column. String columns also get a mode select.
  renderHeaderInput(th, c) {
    th.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'flex w-full items-center gap-1';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'input input-xs input-bordered flex-1';
    input.style.minWidth = '10rem';
    const opCol = this.isOperatorColumn(c);
    input.placeholder = opCol ? '=,>,<  [1,5]  (1,2)' : 'Filter…';
    input.title = opCol
      ? 'Operators: =, >, <, >=, <=, ! (default =)\nRange: [min,max]\nList: (v1,v2,v3)'
      : 'Filter this column';
    const current = this._colFilters[c] || '';
    input.value = current;
    const apply = (val) => {
      if (val) { this._colFilters[c] = val; this._lastFilterCol = c; }
      else delete this._colFilters[c];
      this.saveTableState();
      this.page = 1;
      this.loadData();
    };

    let mode = null;
    if (!opCol) {
      mode = document.createElement('select');
      mode.className = 'select select-xs w-28';
      [['contains', 'Contains'], ['neq', 'Not equal'], ['{empty}', 'Empty'], ['{notempty}', 'Not empty'], ['{null}', 'NULL']]
        .forEach(([v, label]) => {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = label;
          mode.appendChild(o);
        });
      const neq = current.match(/^(?:!=|<>|!)\s*(.*)$/);
      if (['{empty}', '{notempty}', '{null}'].includes(current)) { mode.value = current; input.value = ''; }
      else if (neq) { mode.value = 'neq'; input.value = neq[1]; }
      const syncInput = () => { input.classList.toggle('hidden', mode.value.startsWith('{')); };
      syncInput();
      // Value-less modes apply immediately; the others wait for Enter.
      mode.addEventListener('change', () => {
        syncInput();
        if (mode.value.startsWith('{')) apply(mode.value);
        else input.focus();
      });
      mode.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.exitHeaderFilter(th, c); });
    }

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'btn btn-ghost btn-xs btn-square';
    x.title = 'Cancel filter';
    x.innerHTML = '<i data-lucide="x" class="size-3.5"></i>';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = input.value.trim();
        apply(mode && mode.value === 'neq' && val ? '!=' + val : val);
      } else if (e.key === 'Escape') {
        this.exitHeaderFilter(th, c);
      }
    });
    x.addEventListener('click', () => this.exitHeaderFilter(th, c));
    if (mode) box.append(mode);
    box.append(input, x);
    th.appendChild(box);
    if (window.lucide) window.lucide.createIcons({ root: th });
    if (mode && mode.value.startsWith('{')) mode.focus();
    else input.focus();
  }

  // Exits filter-input mode: clears any active filter for the column and
  // re-queries when that changed the result, otherwise restores the label.
  exitHeaderFilter(th, c) {
    const had = !!this._colFilters[c];
    if (had) { delete this._colFilters[c]; this.saveTableState(); this.page = 1; this.loadData(); }
    else this.renderHeaderLabel(th, c);
  }

  // Fills a data cell: NULL gets a dimmed italic marker so it's distinguishable from ''.
  renderCell(td, v) {
    td.textContent = '';
    if (v === null || v === undefined) {
      const n = document.createElement('span');
      n.className = 'italic text-base-content/40 select-none';
      n.textContent = 'NULL';
      td.appendChild(n);
      return;
    }
    this.highlightInto(td, String(v));
  }

  // Fills a cell with text, wrapping the parts that match the active search
  // term in <mark>. Builds DOM nodes (never innerHTML) so values stay safe.
  highlightInto(td, text) {
    const term = this.search;
    if (!term || !text) { td.textContent = text; return; }

    const hay = this.caseSensitive ? text : text.toLowerCase();
    const needle = this.caseSensitive ? term : term.toLowerCase();
    const mark = (s) => {
      const m = document.createElement('mark');
      m.className = 'bg-warning text-warning-content rounded-sm px-0.5';
      m.textContent = s;
      return m;
    };

    if (this.fuzzy) {
      // Only highlight if the cell actually contains the term as a subsequence.
      let k = 0;
      for (let i = 0; i < hay.length && k < needle.length; i++) {
        if (hay[i] === needle[k]) k++;
      }
      if (k < needle.length) { td.textContent = text; return; }

      const frag = document.createDocumentFragment();
      let buf = '';
      let ti = 0;
      for (let i = 0; i < text.length; i++) {
        if (ti < needle.length && hay[i] === needle[ti]) {
          if (buf) { frag.appendChild(document.createTextNode(buf)); buf = ''; }
          frag.appendChild(mark(text[i]));
          ti++;
        } else {
          buf += text[i];
        }
      }
      if (buf) frag.appendChild(document.createTextNode(buf));
      td.appendChild(frag);
      return;
    }

    // Non-fuzzy: highlight every contiguous occurrence of the term (whole cell only for exact match).
    if (this.exact && hay !== needle) { td.textContent = text; return; }
    let pos = hay.indexOf(needle);
    if (pos === -1) { td.textContent = text; return; }
    const frag = document.createDocumentFragment();
    let idx = 0;
    while (pos !== -1) {
      if (pos > idx) frag.appendChild(document.createTextNode(text.slice(idx, pos)));
      frag.appendChild(mark(text.slice(pos, pos + needle.length)));
      idx = pos + needle.length;
      pos = hay.indexOf(needle, idx);
    }
    if (idx < text.length) frag.appendChild(document.createTextNode(text.slice(idx)));
    td.appendChild(frag);
  }

  // Renders the current page rows as a collapsible JSON tree via JSONEditor.
  renderJson(target, d, visible) {
    const container = document.createElement('div');
    container.className = 'border border-base-300 rounded min-h-0 flex-1';
    container.style.minHeight = '320px';
    target.appendChild(container);

    const data = d.rows.map(row => {
      const o = {};
      visible.forEach(c => { o[c] = row[c] === undefined ? null : row[c]; });
      return o;
    });

    if (typeof JSONEditor === 'undefined') {
      this.info(target, 'JSON viewer failed to load.');
      return;
    }
    this._jsonEditor = new JSONEditor(container, {
      mode: 'view',
      mainMenuBar: true,
      navigationBar: false,
      search: true,
      // Remember which nodes the user collapses (expand-all is the default).
      onExpand: ({ path, isExpand, recursive }) => {
        const key = JSON.stringify(path);
        if (recursive) {
          for (const k of [...this._jsonCollapsed]) {
            if (this.jsonHasPrefix(JSON.parse(k), path)) this._jsonCollapsed.delete(k);
          }
        }
        if (isExpand) this._jsonCollapsed.delete(key);
        else this._jsonCollapsed.add(key);
        this.saveTableState();
      },
    });
    this._jsonEditor.set(data);
    this.restoreJsonView();
  }

  // True when `path` starts with `prefix` (prefix being a shorter/equal path).
  jsonHasPrefix(path, prefix) {
    if (prefix.length > path.length) return false;
    return prefix.every((v, i) => path[i] === v);
  }

  // Default to expand-all, then re-apply any saved collapsed nodes and the
  // remembered search value.
  restoreJsonView() {
    if (!this._jsonEditor) return;
    this._jsonEditor.expandAll();
    this._jsonCollapsed.forEach(key => {
      try { this._jsonEditor.expand({ path: JSON.parse(key), isExpand: false, recursive: false }); } catch (_) { /* stale path */ }
    });
    const sb = this._jsonEditor.searchBox;
    if (sb && sb.dom && sb.dom.search) {
      if (this._jsonSearch) {
        sb.dom.search.value = this._jsonSearch;
        this._jsonEditor.search(this._jsonSearch);
      }
      sb.dom.search.addEventListener('input', () => {
        this._jsonSearch = sb.dom.search.value;
        this.saveTableState();
      });
    }
  }

  // Inline row of checkboxes to toggle column visibility.
  columnChooser(target, d) {
    return this.columnDropdown(target, d);
  }

  nullableColumns(columns, structureColumns = this._structColumns) {
    const metadata = new Map(structureColumns.map(column => [column.name, column.isNullable]));
    const nullable = new Set();
    for (const column of columns) {
      const value = metadata.get(column);
      if (value !== true && value !== false && value !== 0 && value !== 1) return null;
      if (value === true || value === 1) nullable.add(column);
    }
    return nullable;
  }

  // Multi-check dropdown with a filter box, used when there are many columns.
  columnDropdown(target, d) {
    const details = document.createElement('details');
    details.className = 'dropdown';
    details.open = this._colMenuOpen;
    details.addEventListener('toggle', () => { this._colMenuOpen = details.open; });

    const shown = d.columns.length - this.hiddenColumns.size;
    const summary = document.createElement('summary');
    summary.className = 'btn btn-sm bg-orange-500 text-white border-orange-500 hover:bg-orange-600';
    summary.textContent = 'Columns (' + shown + '/' + d.columns.length + ')';
    details.appendChild(summary);

    const cbs = [];
    const syncSummary = () => {
      const n = d.columns.length - this.hiddenColumns.size;
      summary.textContent = 'Columns (' + n + '/' + d.columns.length + ')';
      allCb.checked = this.hiddenColumns.size === 0;
      allCb.indeterminate = this.hiddenColumns.size > 0 && this.hiddenColumns.size < d.columns.length;
    };

    const content = document.createElement('div');
    content.className = 'dropdown-content z-50 mt-1 w-64 rounded-box border border-base-300 bg-base-100 p-2 shadow';

    const filter = document.createElement('input');
    filter.type = 'search';
    filter.className = 'input input-sm input-bordered w-full mb-2';
    filter.placeholder = 'Filter columns…';
    filter.value = this._colFilter;

    const allLabel = document.createElement('label');
    allLabel.className = 'label cursor-pointer justify-start gap-2 font-semibold';
    const allCb = document.createElement('input');
    allCb.type = 'checkbox';
    allCb.className = 'checkbox checkbox-sm';
    allCb.checked = this.hiddenColumns.size === 0;
    allCb.indeterminate = this.hiddenColumns.size > 0 && this.hiddenColumns.size < d.columns.length;
    allCb.addEventListener('change', () => {
      this._showOnlyRequired = false;
      this._requiredPreviousHidden = null;
      if (allCb.checked) this.hiddenColumns.clear();
      else d.columns.forEach(c => this.hiddenColumns.add(c));
      cbs.forEach(x => { x.checked = allCb.checked; });
      requiredCb.checked = false;
      syncSummary();
      this.renderResults();
    });
    const allSpan = document.createElement('span');
    allSpan.className = 'label-text';
    allSpan.textContent = 'Select all';
    allLabel.append(allCb, allSpan);

    const requiredLabel = document.createElement('label');
    requiredLabel.className = 'label cursor-pointer justify-start gap-2 font-semibold';
    const requiredCb = document.createElement('input');
    requiredCb.type = 'checkbox';
    requiredCb.className = 'checkbox checkbox-sm';
    requiredCb.addEventListener('change', () => {
      if (requiredCb.checked) {
        const nullable = this.nullableColumns(d.columns);
        if (!nullable) {
          requiredCb.checked = false;
          requiredCb.title = 'Column nullability metadata is unavailable.';
          return;
        }
        this._requiredPreviousHidden = new Set(this.hiddenColumns);
        this._showOnlyRequired = true;
        this.hiddenColumns = nullable;
      } else {
        this._showOnlyRequired = false;
        this.hiddenColumns = new Set(this._requiredPreviousHidden);
        this._requiredPreviousHidden = null;
      }
      cbs.forEach((cb, i) => { cb.checked = !this.hiddenColumns.has(d.columns[i]); });
      syncSummary();
      this.renderResults();
    });
    const requiredSpan = document.createElement('span');
    requiredSpan.className = 'label-text';
    requiredSpan.textContent = 'Show Only required';
    requiredLabel.append(requiredCb, requiredSpan);

    const list = document.createElement('div');
    list.className = 'flex max-h-64 flex-col overflow-y-auto';

    const rows = d.columns.map(c => {
      const label = document.createElement('label');
      label.className = 'label flex w-full cursor-pointer justify-start gap-2';
      label.dataset.col = c.toLowerCase();
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'checkbox checkbox-sm';
      cb.checked = !this.hiddenColumns.has(c);
      cbs.push(cb);
      cb.addEventListener('change', () => {
        this._showOnlyRequired = false;
        this._requiredPreviousHidden = null;
        requiredCb.checked = false;
        if (cb.checked) this.hiddenColumns.delete(c);
        else this.hiddenColumns.add(c);
        syncSummary();
        this.renderResults();
      });
      const span = document.createElement('span');
      span.className = 'label-text';
      span.textContent = c;
      label.append(cb, span);
      list.appendChild(label);
      return label;
    });

    const applyFilter = () => {
      const q = this._colFilter.trim().toLowerCase();
      rows.forEach(r => r.classList.toggle('hidden', !!q && !r.dataset.col.includes(q)));
    };
    filter.addEventListener('input', () => { this._colFilter = filter.value; applyFilter(); });
    applyFilter();

    this._syncColumnChooser = (refreshResults = true) => {
      const nullable = this._structureStatus === 'ready' ? this.nullableColumns(d.columns) : null;
      requiredCb.disabled = !nullable && !this._showOnlyRequired;
      requiredCb.title = nullable ? 'Show only non-nullable columns' :
        (this._structureStatus === 'loading' ? 'Loading column metadata...' : 'Column nullability metadata is unavailable.');
      requiredCb.checked = this._showOnlyRequired;
      if (nullable && this._showOnlyRequired) {
        this.hiddenColumns = nullable;
        if (refreshResults) this.renderResults();
      }
      cbs.forEach((cb, i) => { cb.checked = !this.hiddenColumns.has(d.columns[i]); });
      syncSummary();
    };
    this._syncColumnChooser(false);
    content.append(filter, allLabel, requiredLabel, list);
    details.appendChild(content);
    return details;
  }

  pagination(d, place) {
    const totalPages = Math.max(1, Math.ceil(d.total / d.pageSize));
    const bar = document.createElement('div');
    bar.className = (place === 'top' ? 'mb-3' : 'mt-3') + ' flex items-center justify-between gap-2';

    const join = document.createElement('div');
    join.className = 'join';

    const prev = document.createElement('button');
    prev.className = 'btn btn-sm join-item';
    prev.textContent = 'Prev';
    prev.disabled = d.page <= 1;
    prev.addEventListener('click', () => { this.page = d.page - 1; this.loadData(); });

    const next = document.createElement('button');
    next.className = 'btn btn-sm join-item';
    next.textContent = 'Next';
    next.disabled = d.page >= totalPages;
    next.addEventListener('click', () => { this.page = d.page + 1; this.loadData(); });

    join.appendChild(prev);
    join.appendChild(next);

    const info = document.createElement('span');
    info.className = 'text-sm text-base-content/60';
    info.textContent = 'Page ' + d.page + ' of ' + totalPages + ' — ' + d.total.toLocaleString() + ' rows';

    const left = document.createElement('div');
    left.className = 'flex items-center gap-2';
    left.appendChild(join);
    left.appendChild(info);

    // Opposite side of the pagination: an info action showing the current
    // query.
    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1';
    // "Clear selections" is shown only while rows are selected (toggled live by
    // updateClearSelectionButtons as checkboxes change).
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.setAttribute('data-clear-sel', '');
    clearBtn.className = 'btn btn-sm btn-ghost text-error gap-1';
    clearBtn.innerHTML = '<i data-lucide="square-x" class="size-4"></i>Clear selections';
    clearBtn.classList.toggle('hidden', !(this._selectedKeys && this._selectedKeys.size));
    clearBtn.addEventListener('click', () => {
      this._selectedKeys = new Set();
      this.saveSelection();
      this.renderResults();
    });
    actions.appendChild(clearBtn);
    if (this._pendingRows.length) {
      if (this._pendingError) {
        const err = document.createElement('span');
        err.className = 'text-sm text-error truncate max-w-xs';
        err.textContent = this._pendingError;
        err.title = this._pendingError;
        actions.appendChild(err);
      }
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.setAttribute('data-save-pending', '');
      saveBtn.className = 'btn btn-sm btn-primary gap-1';
      saveBtn.innerHTML = '<i data-lucide="save" class="size-4"></i>Save (' + this._pendingRows.length + ')';
      saveBtn.title = 'Insert the duplicated rows';
      saveBtn.addEventListener('click', () => this.savePendingRows());
      actions.appendChild(saveBtn);
    }
    const activeFilters = Object.keys(this._colFilters).filter(k => this._colFilters[k]).length;
    if (activeFilters >= 2) {
      const clearFilters = document.createElement('button');
      clearFilters.type = 'button';
      clearFilters.className = 'btn btn-sm btn-ghost text-warning gap-1';
      clearFilters.title = 'Clear all ' + activeFilters + ' column filters';
      clearFilters.innerHTML = '<i data-lucide="filter-x" class="size-4"></i>Clear filters (' + activeFilters + ')';
      clearFilters.addEventListener('click', () => {
        this._colFilters = {};
        this.saveTableState();
        this.page = 1;
        this.loadData();
      });
      actions.appendChild(clearFilters);
    }
    const infoBtn = document.createElement('button');
    infoBtn.type = 'button';
    infoBtn.className = 'btn btn-sm btn-square btn-ghost';
    infoBtn.title = 'Table info';
    infoBtn.innerHTML = '<i data-lucide="info" class="size-4"></i>';
    infoBtn.addEventListener('click', () => this.showInfo());
    actions.append(infoBtn);

    bar.appendChild(left);
    bar.appendChild(actions);
    if (window.lucide) window.lucide.createIcons({ root: bar });
    return bar;
  }

  // Shows a modal with the SQL query that produced exactly what the user is
  // currently seeing (current page, search, column filters and sort), plus a
  // copy button.
  showInfo() {
    const d = this._lastData;
    if (!d) return;

    const dlg = document.createElement('dialog');
    dlg.className = 'modal';
    const box = document.createElement('div');
    box.className = 'modal-box relative max-w-2xl';

    // Reflect exactly what the user sees: the selected (visible) columns
    // instead of SELECT *, keeping the server-built WHERE / ORDER BY / paging.
    const visible = d.columns.filter(c => !this.hiddenColumns.has(c));
    const cols = visible.length
      ? visible.map(c => '[' + String(c).replace(/]/g, ']]') + ']').join(', ')
      : '*';
    let sql = d.sql || 'SELECT * FROM ' + this.database + '.' + this.schema + '.' + this.table;
    sql = sql.replace(/^SELECT \*/, 'SELECT ' + cols);

    // Render the query with the same syntax-highlighted CodeMirror editor used
    // for function/view definitions. The copy button overlays the top-right
    // corner of the code panel, like a markdown code block.
    const editorWrap = document.createElement('div');
    editorWrap.className = 'relative mt-3';
    const editorHost = document.createElement('div');
    editorHost.className = 'max-h-80 overflow-auto rounded-lg border border-base-300 bg-base-200';
    editorWrap.appendChild(editorHost);
    box.appendChild(editorWrap);

    let editor = null;
    if (window.SqlEditor) {
      editor = window.SqlEditor.create(editorHost, sql, this.isDark());
    } else {
      const pre = document.createElement('pre');
      pre.className = 'overflow-auto p-3 text-sm whitespace-pre-wrap break-all';
      const code = document.createElement('code');
      code.textContent = sql;
      pre.appendChild(code);
      editorHost.appendChild(pre);
    }

    // Icon-only copy button overlaid on the top-right corner of the code panel.
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn btn-xs btn-square btn-ghost';
    copy.style.position = 'absolute';
    copy.style.right = '0.5rem';
    copy.style.top = '-1.75rem';
    copy.style.zIndex = '10';
    copy.title = 'Copy query';
    copy.innerHTML = '<i data-lucide="copy" class="size-3.5"></i>';
    copy.addEventListener('click', () => {
      navigator.clipboard.writeText(sql).then(() => {
        copy.innerHTML = '<i data-lucide="check" class="size-3.5"></i>';
        if (window.lucide) window.lucide.createIcons({ root: copy });
        setTimeout(() => dlg.close(), 300);
      });
    });
    editorWrap.appendChild(copy);

    dlg.appendChild(box);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = '<button>close</button>';
    dlg.appendChild(backdrop);

    dlg.addEventListener('close', () => {
      if (editor) { editor.destroy(); editor = null; }
      dlg.remove();
    });
    this.appendChild(dlg);
    if (window.lucide) window.lucide.createIcons({ root: dlg });
    dlg.showModal();
  }

  isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  // ---- Structure tab -----------------------------------------------------
  async loadStructure() {
    const version = ++this._structureVersion;
    this._structureStatus = 'loading';
    if (this._syncColumnChooser) this._syncColumnChooser();
    const target = this.panel('structure');
    let results = null;
    if (target) {
      this.buildStructurePanel();
      results = target.querySelector('[data-struct-results]');
      this.info(results, 'Loading structure…');
    }
    try {
      const d = await this.api('columns', {
        connectionString: this.cs,
        database: this.database,
        schema: this.schema,
        table: this.table,
      });
      if (version !== this._structureVersion) return;
      if (!d.ok) throw new Error(d.error || 'Failed to load column metadata.');
      this._structColumns = d.columns || [];
      this._structureStatus = 'ready';
      this.updateForeignKeyIndicators();
      if (this._syncColumnChooser) this._syncColumnChooser();
      if (results) this.renderStructure();
    } catch (e) {
      if (version !== this._structureVersion) return;
      this._structureStatus = 'error';
      if (this._syncColumnChooser) this._syncColumnChooser();
      const message = (e && e.message) || 'Failed to load column metadata.';
      if (results) this.error(results, message);
      const error = this.querySelector('[data-column-error]');
      if (error) {
        error.textContent = 'Foreign-key indicators unavailable: ' + message;
        error.classList.remove('hidden');
      }
    }
  }

  // Builds the results container once; the per-column filter funnels live in
  // the table headers rendered by renderStructure (mirrors the Data tab).
  buildStructurePanel() {
    const target = this.panel('structure');
    if (!target) return;
    target.innerHTML = '';
    const results = document.createElement('div');
    results.setAttribute('data-struct-results', '');
    results.setAttribute('data-pin', '');
    results.style.display = 'flex';
    results.style.flexDirection = 'column';
    results.style.minHeight = '0';
    target.appendChild(results);
  }

  // SQL Server max_length is in bytes (-1 = MAX); n-types use 2 bytes per char.
  _typeLabel(col) {
    const t = String(col.type || '');
    const lower = t.toLowerCase();
    if (col.maxLength == null || !/^(n?varchar|n?char|varbinary|binary)$/.test(lower)) return t;
    if (col.maxLength === -1) return `${t}(max)`;
    const len = lower.startsWith('n') ? col.maxLength / 2 : col.maxLength;
    return `${t}(${len})`;
  }

  // Structure columns, each with a stable key and a value accessor used for
  // both the per-column filter and sorting.
  structDefs() {
    return [
      { key: 'name', label: 'Column', text: col => col.name || '' },
      { key: 'type', label: 'Type', text: col => this._typeLabel(col) },
      { key: 'nullable', label: 'Nullable', text: col => (col.isNullable ? 'YES' : 'NO') },
      { key: 'keys', label: 'Key', text: col => [
        col.isPrimaryKey ? 'PK' : '',
        col.isForeignKey ? 'FK' : '',
        (!col.isPrimaryKey && col.isUnique) ? 'Unique' : '',
      ].filter(Boolean).join(' ') },
    ];
  }

  renderStructure() {
    const target = this.panel('structure');
    if (!target) return;
    const results = target.querySelector('[data-struct-results]');
    if (!results) return;
    results.innerHTML = '';

    const all = this._structColumns || [];
    if (!all.length) { this.info(results, 'No columns.'); return; }

    const defs = this.structDefs();
    // Case-insensitive substring per column, matching the Data tab's filters.
    let rows = all.filter(col => defs.every(d => {
      const f = this._structColFilters[d.key];
      if (!f) return true;
      return String(d.text(col)).toLowerCase().includes(String(f).toLowerCase());
    }));

    if (this._structSortCol) {
      const def = defs.find(d => d.key === this._structSortCol);
      if (def) {
        rows = rows.slice().sort((a, b) =>
          this._structSortDir * String(def.text(a)).localeCompare(String(def.text(b)), undefined, { numeric: true, sensitivity: 'base' }));
      }
    }

    if (!rows.length) { this.emptyStructure(results); return; }

    const wrap = document.createElement('div');
    wrap.className = 'overflow-auto min-h-0 flex-1';
    const table = document.createElement('table');
    table.className = 'table table-zebra table-sm';

    const thead = document.createElement('thead');
    thead.className = 'sticky top-0 z-10 bg-base-100';
    const htr = document.createElement('tr');
    defs.forEach(def => {
      const th = document.createElement('th');
      this.renderStructHeaderLabel(th, def);
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach(col => {
      const tr = document.createElement('tr');
      const name = document.createElement('td');
      name.textContent = col.name;
      const type = document.createElement('td');
      type.textContent = this._typeLabel(col);
      const nullable = document.createElement('td');
      nullable.textContent = col.isNullable ? 'YES' : 'NO';
      const key = document.createElement('td');
      key.className = 'flex gap-1';
      if (col.isPrimaryKey) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-sm badge-primary';
        badge.textContent = 'PK';
        key.appendChild(badge);
      }
      if (col.isForeignKey) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-sm badge-secondary';
        badge.textContent = 'FK';
        key.appendChild(badge);
      }
      if (!col.isPrimaryKey && col.isUnique) {
        const badge = document.createElement('span');
        badge.className = 'badge badge-sm badge-accent';
        badge.textContent = 'Unique';
        key.appendChild(badge);
      }
      tr.appendChild(name);
      tr.appendChild(type);
      tr.appendChild(nullable);
      tr.appendChild(key);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    results.appendChild(wrap);
    window.pinScrollAreas(this);
  }

  // Empty-results state when active filters match nothing, offering a way to
  // clear them (the headers that hold the filter icons aren't rendered).
  emptyStructure(target) {
    const active = Object.keys(this._structColFilters).filter(k => this._structColFilters[k]);
    if (!active.length) { this.info(target, 'No columns.'); return; }
    const wrap = document.createElement('div');
    wrap.className = 'flex items-center gap-3';
    const p = document.createElement('p');
    p.className = 'text-base-content/60';
    p.textContent = 'No columns match the active filter.';
    const btn = document.createElement('button');
    btn.className = 'btn btn-sm btn-ghost text-error';
    btn.innerHTML = '<i data-lucide="filter-x" class="size-4"></i> Clear filters';
    btn.addEventListener('click', () => {
      this._structColFilters = {};
      this.saveTableState();
      this.renderStructure();
    });
    wrap.append(p, btn);
    target.appendChild(wrap);
    if (window.lucide) window.lucide.createIcons({ root: wrap });
  }

  // Structure header in label mode: sortable name plus a filter toggle icon,
  // tinted when a filter is active. Mirrors the Data tab's renderHeaderLabel.
  renderStructHeaderLabel(th, def) {
    const c = def.key;
    th.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'flex items-center justify-between gap-2';
    const label = document.createElement('span');
    label.className = 'inline-flex cursor-pointer select-none items-center gap-1';
    label.title = 'Sort by ' + def.label;
    const name = document.createElement('span');
    name.textContent = def.label;
    const arrow = document.createElement('span');
    arrow.className = 'text-base-content/40 text-xs';
    arrow.textContent = this._structSortCol === c ? (this._structSortDir === 1 ? '\u25b2' : '\u25bc') : '';
    label.append(name, arrow);
    label.addEventListener('click', () => {
      if (this._structSortCol === c) this._structSortDir = -this._structSortDir;
      else { this._structSortCol = c; this._structSortDir = 1; }
      this.saveTableState();
      this.renderStructure();
    });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-xs btn-square';
    const active = !!this._structColFilters[c];
    btn.title = active ? ('Filter: ' + this._structColFilters[c]) : 'Filter this column';
    btn.innerHTML = '<i data-lucide="filter" class="size-3' + (active ? ' text-primary' : '') + '"></i>';
    btn.addEventListener('click', () => this.renderStructHeaderInput(th, def));
    const right = document.createElement('div');
    right.className = 'flex items-center gap-1';
    right.appendChild(window.makeCopyButton(def.label, 'Copy column name'));
    if (active) {
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'btn btn-ghost btn-xs btn-square';
      clr.title = 'Clear filter';
      clr.innerHTML = '<i data-lucide="filter-x" class="size-3 text-error"></i>';
      clr.addEventListener('click', () => { delete this._structColFilters[c]; this.saveTableState(); this.renderStructure(); });
      right.appendChild(clr);
    } else {
      right.appendChild(btn);
    }
    box.append(label, right);
    th.appendChild(box);
    if (window.lucide) window.lucide.createIcons({ root: th });
  }

  // Structure header in input mode: type a filter value; Enter applies, X or
  // Escape exits. Mirrors the Data tab's renderHeaderInput.
  renderStructHeaderInput(th, def) {
    const c = def.key;
    th.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'flex w-full items-center gap-1';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'input input-xs input-bordered flex-1';
    input.style.minWidth = '10rem';
    input.placeholder = 'Filter…';
    input.value = this._structColFilters[c] || '';
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'btn btn-ghost btn-xs btn-square';
    x.title = 'Cancel filter';
    x.innerHTML = '<i data-lucide="x" class="size-3.5"></i>';
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = input.value.trim();
        if (val) this._structColFilters[c] = val;
        else delete this._structColFilters[c];
        this.saveTableState();
        this.renderStructure();
      } else if (e.key === 'Escape') {
        this.exitStructHeaderFilter(th, def);
      }
    });
    x.addEventListener('click', () => this.exitStructHeaderFilter(th, def));
    box.append(input, x);
    th.appendChild(box);
    if (window.lucide) window.lucide.createIcons({ root: th });
    input.focus();
  }

  exitStructHeaderFilter(th, def) {
    const c = def.key;
    if (this._structColFilters[c]) { delete this._structColFilters[c]; this.saveTableState(); this.renderStructure(); }
    else this.renderStructHeaderLabel(th, def);
  }

  // ---- Relations tab -----------------------------------------------------
  async loadRelations() {
    const target = this.panel('relations');
    this.info(target, 'Loading relations…');
    const d = await this.api('relations', {
      connectionString: this.cs,
      database: this.database,
      schema: this.schema,
      table: this.table,
    });
    if (!d.ok) { this.error(target, d.error); return; }
    const isolated = !((d.references || []).length) && !((d.referencedBy || []).length);
    this.applyEmptyRelationsTab(isolated);
    this.renderRelations(target, d);
  }

  // Removes the Relations tab entirely when the table is isolated (has no
  // foreign-key relationships), switching to another tab if it was active.
  applyEmptyRelationsTab(isolated) {
    if (!isolated) return;
    const input = this.querySelector('input[data-tab="Relations"]');
    const panelEl = this.querySelector('[data-tabpanel="Relations"]');
    if (!input) return;
    const wasActive = input.checked;
    input.remove();
    if (panelEl) panelEl.remove();
    if (wasActive) {
      const next = this.querySelector('input[role="tab"]');
      if (next) {
        next.checked = true;
        next.dispatchEvent(new Event('change'));
      }
    }
  }

  // Reads the computed background color of a badge so graph nodes match the
  // exact daisyUI badge colors used elsewhere in the app.
  badgeColor(classes) {
    const el = document.createElement('span');
    el.className = classes;
    el.style.position = 'absolute';
    el.style.visibility = 'hidden';
    this.appendChild(el);
    const color = getComputedStyle(el).backgroundColor;
    this.removeChild(el);
    return color || '#888';
  }

  // Injects the blinking-stroke keyframes used to highlight the node whose
  // detail overlay is open — identical to the search-hit effect in the database
  // relations tab (once per document).
  ensureRelSelectStyles() {
    if (document.getElementById('td-rel-select-style')) return;
    const style = document.createElement('style');
    style.id = 'td-rel-select-style';
    style.textContent =
      '@keyframes tdRelBlink{0%,100%{stroke:#ffffff}50%{stroke:#38bdf8}}' +
      '.td-rel-selected{animation:tdRelBlink .8s ease-in-out infinite;stroke-width:3px}';
    document.head.appendChild(style);
  }

  renderRelations(target, rel) {
    if (this._relSim) { this._relSim.stop(); this._relSim = null; }
    this.closeNodeOverlay();
    this.ensureRelSelectStyles();
    target.innerHTML = '';

    const references = rel.references || [];
    const referencedBy = rel.referencedBy || [];
    if (!references.length && !referencedBy.length) {
      this.info(target, 'No foreign-key relationships.');
      return;
    }
    if (typeof d3 === 'undefined') { this.info(target, 'Graph library failed to load.'); return; }

    const colorCenter = this.badgeColor('badge badge-primary');
    const colorRef = this.badgeColor('badge badge-secondary');
    const colorBy = this.badgeColor('bg-green-500');

    // Legend
    const legend = document.createElement('div');
    legend.className = 'mb-2 flex flex-wrap gap-4 text-sm';
    [[colorCenter, 'This table'], [colorRef, 'References (outgoing)'], [colorBy, 'Referenced by (incoming)']]
      .forEach(([c, label]) => {
        const item = document.createElement('span');
        item.className = 'flex items-center gap-2';
        const dot = document.createElement('span');
        dot.className = 'inline-block size-3 rounded-full';
        dot.style.backgroundColor = c;
        const txt = document.createElement('span');
        txt.textContent = label;
        item.append(dot, txt);
        legend.appendChild(item);
      });
    target.appendChild(legend);

    const hint = document.createElement('p');
    hint.className = 'mb-2 text-xs text-base-content/50';
    hint.textContent = 'Click a node to see its details in an overlay. Ctrl+click a node to switch to that table.';
    target.appendChild(hint);

    const center = { id: this.table, group: 'center', color: colorCenter, r: 14 };
    const nodes = [center];
    const links = [];
    const seen = new Map([[center.id, center]]);
    const addNode = (name, color, group) => {
      let n = seen.get(name);
      if (!n) { n = { id: name, color, r: 10, group }; seen.set(name, n); nodes.push(n); }
      return n;
    };
    references.forEach(name => links.push({ source: center.id, target: addNode(name, colorRef, 'ref').id }));
    referencedBy.forEach(name => links.push({ source: addNode(name, colorBy, 'by').id, target: center.id }));

    const width = target.clientWidth || 800;
    const legendBottom = hint.getBoundingClientRect().bottom;
    const height = Math.max(360, Math.floor(window.innerHeight - legendBottom - 24));

    const svg = d3.create('svg')
      .attr('width', '100%')
      .attr('height', height)
      .attr('viewBox', [0, 0, width, height])
      .attr('class', 'w-full rounded-lg border border-base-300 bg-base-100')
      .attr('fill', 'currentColor');

    // Arrowhead marker
    svg.append('defs').append('marker')
      .attr('id', 'rel-arrow-' + this._uid)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 20)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', '#94a3b8');

    const link = svg.append('g')
      .attr('stroke', '#94a3b8')
      .attr('stroke-width', 1.5)
      .selectAll('line')
      .data(links)
      .join('line')
      .attr('marker-end', 'url(#rel-arrow-' + this._uid + ')');

    const node = svg.append('g')
      .selectAll('g')
      .data(nodes)
      .join('g')
      .call(d3.drag()
        .on('start', (event, d) => {
          if (!event.active) sim.alphaTarget(0.3).restart();
          d.fx = d.x; d.fy = d.y; d.__moved = false;
        })
        .on('drag', (event, d) => { d.fx = event.x; d.fy = event.y; d.__moved = true; })
        .on('end', (event, d) => {
          if (!event.active) sim.alphaTarget(0);
          d.fx = null; d.fy = null;
        }));

    this._relNodeSel = node;

    node.style('cursor', 'pointer')
      .on('click', (event, d) => {
        if (event.ctrlKey || event.metaKey) {
          event.stopPropagation();
          this.navigateToTable(d.id);
          return;
        }
        if (d.__moved) return;
        this.showNodeOverlay(d, links, target);
      })
      .on('mouseenter', (event) => {
        this._hoverNodeEl = event.currentTarget;
        this.updateHoverUnderline(event.ctrlKey || event.metaKey);
      })
      .on('mousemove', (event) => this.updateHoverUnderline(event.ctrlKey || event.metaKey))
      .on('mouseleave', () => { this.updateHoverUnderline(false); this._hoverNodeEl = null; });

    // Toggle the hovered node's underline as Ctrl/Cmd is pressed or released.
    if (!this._relKeyHandler) {
      this._relKeyHandler = (e) => this.updateHoverUnderline(e.ctrlKey || e.metaKey);
      window.addEventListener('keydown', this._relKeyHandler);
      window.addEventListener('keyup', this._relKeyHandler);
    }

    node.append('circle')
      .attr('r', d => d.r)
      .attr('fill', d => d.color)
      .attr('class', 'stroke-base-100')
      .attr('stroke-width', 2);

    node.append('text')
      .text(d => d.id)
      .attr('x', 0)
      .attr('y', d => d.r + 14)
      .attr('text-anchor', 'middle')
      .attr('font-size', 12)
      .attr('font-weight', d => (d.group === 'center' ? 700 : 400))
      .attr('fill', 'currentColor');

    const sim = d3.forceSimulation(nodes)
      .force('link', d3.forceLink(links).id(d => d.id).distance(120))
      .force('charge', d3.forceManyBody().strength(-400))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('collide', d3.forceCollide().radius(d => d.r + 24))
      .on('tick', () => {
        link
          .attr('x1', d => d.source.x)
          .attr('y1', d => d.source.y)
          .attr('x2', d => d.target.x)
          .attr('y2', d => d.target.y);
        node.attr('transform', d => `translate(${d.x},${d.y})`);
      });
    this._relSim = sim;

    // Anchor the node overlay inside the relations panel.
    target.style.position = 'relative';
    target.appendChild(svg.node());
  }

  // Underlines the currently hovered node's label while Ctrl/Cmd is held, to
  // signal that a Ctrl+click will open (navigate to) that table.
  updateHoverUnderline(on) {
    if (!this._hoverNodeEl) return;
    const text = this._hoverNodeEl.querySelector('text');
    if (text) text.style.textDecoration = on ? 'underline' : '';
  }

  // Navigates the app to another table by name (Ctrl/Cmd+click on a node).
  navigateToTable(name) {
    try {
      if (typeof selectTable !== 'function') return;
      const tables = (typeof dbTables !== 'undefined' && dbTables[this.database]) || [];
      const t = tables.find(x => x.name === name) || { name: name, schemaName: 'dbo' };
      selectTable(this.database, t);
    } catch (e) { /* navigation unavailable */ }
  }

  // Transparent overlay anchored to the right of the relations panel showing
  // the clicked node's attributes and all of its fields.
  showNodeOverlay(d, links, target) {
    this.closeNodeOverlay();

    const roleMap = {
      center: ['This table', 'badge badge-primary'],
      ref: ['Referenced by this table', 'badge badge-secondary'],
      by: ['References this table', 'badge bg-green-500 text-white border-none'],
    };
    const [roleLabel, roleBadge] = roleMap[d.group] || ['Table', 'badge'];

    const outgoing = links
      .filter(l => (l.source.id || l.source) === d.id)
      .map(l => l.target.id || l.target);
    const incoming = links
      .filter(l => (l.target.id || l.target) === d.id)
      .map(l => l.source.id || l.source);

    const overlay = document.createElement('div');
    overlay.className = 'absolute right-0 top-0 z-40 h-full w-80 max-w-[85vw] overflow-y-auto ' +
      'border-l border-base-300 bg-base-100/80 p-4 shadow-xl backdrop-blur-md rounded-r-lg';

    const head = document.createElement('div');
    head.className = 'mb-4 flex items-start justify-between gap-2';
    const title = document.createElement('h3');
    title.className = 'text-lg font-bold break-all';
    title.textContent = d.id;
    const close = document.createElement('button');
    close.className = 'btn btn-sm btn-circle btn-ghost';
    close.textContent = '✕';
    close.addEventListener('click', () => this.closeNodeOverlay());
    head.append(title, close);
    overlay.appendChild(head);

    const attr = (label, valueNode) => {
      const row = document.createElement('div');
      row.className = 'mb-3';
      const l = document.createElement('div');
      l.className = 'text-xs uppercase tracking-wide text-base-content/60 mb-1';
      l.textContent = label;
      row.append(l, valueNode);
      overlay.appendChild(row);
    };

    const roleEl = document.createElement('span');
    roleEl.className = roleBadge;
    roleEl.textContent = roleLabel;
    attr('Role', roleEl);

    const nameEl = document.createElement('div');
    nameEl.className = 'font-medium break-all';
    nameEl.textContent = d.id;
    attr('Table', nameEl);

    const linkList = (names) => {
      const box = document.createElement('div');
      box.className = 'flex flex-wrap gap-1';
      if (!names.length) {
        const none = document.createElement('span');
        none.className = 'text-base-content/50 text-sm';
        none.textContent = 'None';
        box.appendChild(none);
      } else {
        names.forEach(n => {
          const b = document.createElement('span');
          b.className = 'badge badge-sm badge-ghost break-all';
          b.textContent = n;
          box.appendChild(b);
        });
      }
      return box;
    };

    attr('References (' + outgoing.length + ')', linkList(outgoing));
    attr('Referenced by (' + incoming.length + ')', linkList(incoming));

    // Fields of the clicked table (loaded on demand).
    const fieldsBox = document.createElement('div');
    const loading = document.createElement('span');
    loading.className = 'text-base-content/50 text-sm';
    loading.textContent = 'Loading…';
    fieldsBox.appendChild(loading);
    attr('Fields', fieldsBox);

    const hint = document.createElement('p');
    hint.className = 'mt-4 text-xs text-base-content/50';
    hint.textContent = 'Double-click a node to open that table.';
    overlay.appendChild(hint);

    (target || this.panel('relations')).appendChild(overlay);
    this._relOverlay = overlay;

    // Glow the node whose overlay is showing so it stands out in the graph.
    this.setSelectedNodeGlow(d);

    this.loadNodeFields(d.id, fieldsBox, overlay);
  }

  // Fetches and renders all columns of a table into the overlay's Fields box.
  async loadNodeFields(tableName, fieldsBox, overlay) {
    const res = await this.api('columns', {
      connectionString: this.cs,
      database: this.database,
      schema: this.schema,
      table: tableName,
    });
    // Overlay may have been closed/replaced while loading.
    if (this._relOverlay !== overlay) return;
    fieldsBox.innerHTML = '';
    if (!res.ok || !res.columns || !res.columns.length) {
      const none = document.createElement('span');
      none.className = 'text-base-content/50 text-sm';
      none.textContent = res.ok ? 'No columns.' : (res.error || 'Failed to load fields.');
      fieldsBox.appendChild(none);
      return;
    }
    const list = document.createElement('div');
    list.className = 'flex flex-col divide-y divide-base-300 rounded border border-base-300';
    res.columns.forEach(col => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-2 px-2 py-1';
      const left = document.createElement('div');
      left.className = 'flex min-w-0 items-center gap-1';
      const nm = document.createElement('span');
      nm.className = 'truncate text-sm font-medium';
      nm.textContent = col.name;
      left.appendChild(nm);
      if (col.isPrimaryKey) {
        const b = document.createElement('span');
        b.className = 'badge badge-xs badge-primary';
        b.textContent = 'PK';
        left.appendChild(b);
      }
      if (col.isForeignKey) {
        const b = document.createElement('span');
        b.className = 'badge badge-xs badge-secondary';
        b.textContent = 'FK';
        left.appendChild(b);
      }
      if (!col.isPrimaryKey && col.isUnique) {
        const b = document.createElement('span');
        b.className = 'badge badge-xs badge-accent';
        b.textContent = 'U';
        left.appendChild(b);
      }
      const type = document.createElement('span');
      type.className = 'shrink-0 text-xs text-base-content/60';
      type.textContent = col.type + (col.isNullable ? '' : ' ·NN');
      row.append(left, type);
      list.appendChild(row);
    });
    fieldsBox.appendChild(list);
  }

  closeNodeOverlay() {
    if (this._relOverlay) { this._relOverlay.remove(); this._relOverlay = null; }
    this.setSelectedNodeGlow(null);
  }

  // Toggles the blinking-stroke highlight on the graph node matching datum `d`
  // (pass null to clear the highlight from every node).
  setSelectedNodeGlow(d) {
    if (!this._relNodeSel) return;
    this._relNodeSel.select('circle').classed('td-rel-selected', nd => !!d && nd === d);
  }
}

customElements.define('table-details', TableDetails);
