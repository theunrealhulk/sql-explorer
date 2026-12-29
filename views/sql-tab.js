// Shared SQL scratch-editor tab used by <table-details> and <db-details> so the
// SQL tab is identical everywhere: an editable CodeMirror editor with syntax
// highlighting, schema-aware autocompletion (IntelliSense) and live red-squiggly
// syntax linting, plus a Run button (Ctrl/Cmd+Enter) that executes the query
// against the active connection string + database and shows the results.
window.SqlScratchTab = {
  _drafts: new Map(),

  getDraft(key) {
    const draft = this._drafts.get(key);
    return draft && draft.dirty ? draft.text : undefined;
  },

  draftKeys(prefix) {
    return [...this._drafts].filter(([key, draft]) => key.startsWith(prefix) && draft.dirty).map(([key]) => key);
  },

  takeDrafts(prefix) {
    const drafts = [];
    for (const [key, draft] of this._drafts) {
      if (!key.startsWith(prefix)) continue;
      clearTimeout(draft.timer);
      if (draft.dirty) drafts.push({ key, text: draft.text, saveId: draft.saveId });
      this._drafts.delete(key);
    }
    return drafts;
  },

  restoreDrafts(drafts) {
    drafts.forEach(draft => this._drafts.set(draft.key, { ...draft, dirty: !draft.persisted, timer: null }));
  },

  // [category, icon] in toolbar order.
  _routineDefs: [
    ['Functions', '<svg xmlns="http://www.w3.org/2000/svg" width="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><path d="M9 17c2 0 2.8-1 2.8-2.8V10c0-2 1-3.3 3.2-3"/><path d="M9 11.2h5.7"/></svg>'],
    ['Stored Procedures', '<svg xmlns="http://www.w3.org/2000/svg" width="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 8h8"/><path d="M7 12h10"/><path d="M7 16h6"/></svg>'],
    ['Triggers', '<svg xmlns="http://www.w3.org/2000/svg" width="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.914 4a1.5 1.5 0 00-2.474-1.561l-9 9A1.5 1.5 0 005.5 14h4.002a.5.5 0 01.471.666L8.086 20a1.5 1.5 0 002.475 1.56l9-9A1.5 1.5 0 0018.5 10h-3.997a.5.5 0 01-.472-.667z"/></svg>'],
  ],

  async mount(host, opts) {
    host.innerHTML = '';

    const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark';

    // Lay everything out inside an inner container so we don't touch the host's
    // own classes (the host is a daisyUI `.tab-content` panel whose class
    // controls tab show/hide — overwriting it would break the other tabs).
    const root = document.createElement('div');
    root.className = 'flex flex-col gap-2';
    host.appendChild(root);

    // Make the tab fill the available viewport height so the editor/results
    // split can use it. Recomputed on resize.
    const sizeHost = () => {
      const top = root.getBoundingClientRect().top;
      root.style.height = Math.max(320, window.innerHeight - top - 16) + 'px';
    };
    sizeHost();
    window.addEventListener('resize', sizeHost);

    // Toolbar: Run buttons + hint.
    const bar = document.createElement('div');
    bar.className = 'relative flex flex-wrap items-center gap-3 shrink-0';
    const runAll = document.createElement('button');
    runAll.type = 'button';
    runAll.className = 'btn btn-sm btn-square btn-primary';
    runAll.title = 'Run all (Ctrl+Shift+Enter)';
    runAll.innerHTML = '<i data-lucide="play" class="size-4"></i>';
    const runCurrent = document.createElement('button');
    runCurrent.type = 'button';
    runCurrent.className = 'btn btn-sm btn-square btn-outline btn-primary';
    runCurrent.title = 'Run current or selected statement (Ctrl+Enter)';
    runCurrent.innerHTML = '<i data-lucide="step-forward" class="size-4"></i>';
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn btn-sm btn-square btn-success';
    refreshBtn.innerHTML = '<i data-lucide="refresh-cw" class="size-4"></i>';
    refreshBtn.disabled = true;
    const trashBtn = document.createElement('button');
    trashBtn.type = 'button';
    trashBtn.className = 'btn btn-sm btn-square btn-error';
    trashBtn.innerHTML = '<i data-lucide="trash" class="size-4"></i>';
    trashBtn.disabled = true;
    // Centered group: decrease / increase the editor font size.
    const fontGroup = document.createElement('div');
    fontGroup.className = 'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-1';
    const decFont = document.createElement('button');
    decFont.type = 'button';
    decFont.className = 'btn btn-sm btn-square btn-ghost';
    decFont.title = 'Decrease font size';
    decFont.innerHTML = '<i data-lucide="zoom-out" class="size-4"></i>';
    const incFont = document.createElement('button');
    incFont.type = 'button';
    incFont.className = 'btn btn-sm btn-square btn-ghost';
    incFont.title = 'Increase font size';
    incFont.innerHTML = '<i data-lucide="zoom-in" class="size-4"></i>';
    fontGroup.append(decFont, incFont);
    // View toggle: render the results as a table (default) or as a JSON tree.
    // Selecting JSON also switches the editor/results split from horizontal
    // (stacked) to vertical (side-by-side).
    const viewGroup = document.createElement('div');
    viewGroup.className = 'join';
    const tableViewBtn = document.createElement('button');
    tableViewBtn.type = 'button';
    tableViewBtn.className = 'btn btn-sm btn-square btn-ghost join-item';
    tableViewBtn.title = 'Table view';
    tableViewBtn.innerHTML = '<i data-lucide="table" class="size-4"></i>';
    const jsonViewBtn = document.createElement('button');
    jsonViewBtn.type = 'button';
    jsonViewBtn.className = 'btn btn-sm btn-square btn-ghost join-item';
    jsonViewBtn.title = 'JSON view';
    jsonViewBtn.innerHTML = '<i data-lucide="braces" class="size-4"></i>';
    viewGroup.append(tableViewBtn, jsonViewBtn);
    fontGroup.append(viewGroup);
    // Right-aligned group: copy / export / load the editor contents.
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-sm btn-square btn-ghost ml-auto';
    copyBtn.title = 'Copy';
    copyBtn.innerHTML = '<i data-lucide="clipboard" class="size-4"></i>';
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'btn btn-sm btn-square btn-ghost';
    exportBtn.title = 'Export';
    exportBtn.innerHTML = '<i data-lucide="download" class="size-4"></i>';
    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn btn-sm btn-square btn-ghost';
    loadBtn.title = 'Load SQL file';
    loadBtn.innerHTML = '<i data-lucide="upload" class="size-4"></i>';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.sql,text/plain';
    fileInput.className = 'hidden';
    // Functions / stored procedures / triggers of the database (filled once loaded).
    const routineGroup = document.createElement('div');
    routineGroup.className = 'flex items-center gap-1';
    bar.append(runAll, runCurrent, refreshBtn, trashBtn, routineGroup, fontGroup, copyBtn, exportBtn, loadBtn, fileInput);
    if (window.lucide) window.lucide.createIcons({ root: bar });

    // Editor — starts at 40% of the remaining height; user-resizable via the
    // splitter below. `relative` so the results-navigation overlay can anchor
    // to its bottom-right corner (and follow it while resizing).
    const wrap = document.createElement('div');
    wrap.className = 'relative overflow-hidden rounded-lg border border-base-300 bg-base-200 min-h-0';
    wrap.style.flex = '0 0 40%';

    // Draggable splitter to adjust the editor/results sizes. Orientation flips
    // between horizontal (stacked) and vertical (side-by-side) with the view.
    const splitter = document.createElement('div');
    splitter.className = 'dashed-sep-h shrink-0 h-1.5 cursor-row-resize transition-colors';
    splitter.setAttribute('role', 'separator');
    splitter.setAttribute('aria-orientation', 'horizontal');

    // Results — fills the remaining space and scrolls internally.
    const results = document.createElement('div');
    results.className = 'overflow-auto min-h-0';
    results.style.flex = '1 1 0';

    // Split container: holds the editor, splitter and results. Its flex
    // direction is toggled to switch between stacked and side-by-side layouts.
    const split = document.createElement('div');
    split.className = 'flex flex-col gap-0 min-h-0';
    split.style.flex = '1 1 0';
    split.append(wrap, splitter, results);

    root.append(bar, split);

    // Whether the results/editor are arranged vertically (side-by-side).
    let vertical = false;
    const applyOrientation = () => {
      if (vertical) {
        split.classList.remove('flex-col');
        split.classList.add('flex-row');
        splitter.className = 'dashed-sep-v shrink-0 w-1.5 cursor-col-resize transition-colors';
        splitter.setAttribute('aria-orientation', 'vertical');
        wrap.style.flex = '0 0 50%';
      } else {
        split.classList.remove('flex-row');
        split.classList.add('flex-col');
        splitter.className = 'dashed-sep-h shrink-0 h-1.5 cursor-row-resize transition-colors';
        splitter.setAttribute('aria-orientation', 'horizontal');
        wrap.style.flex = '0 0 40%';
      }
    };

    // Splitter drag: resize the editor pane between 15% and 85% of the area
    // available below the toolbar.
    let dragging = false;
    const onDown = (e) => {
      dragging = true;
      splitter.classList.add('dashed-sep-active');
      document.body.style.userSelect = 'none';
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!dragging) return;
      const rect = split.getBoundingClientRect();
      if (vertical) {
        const avail = rect.right - rect.left;
        let w = e.clientX - rect.left;
        w = Math.max(avail * 0.15, Math.min(avail * 0.85, w));
        wrap.style.flex = '0 0 ' + w + 'px';
      } else {
        const top = wrap.getBoundingClientRect().top;
        const avail = rect.bottom - top;
        let h = e.clientY - top;
        h = Math.max(avail * 0.15, Math.min(avail * 0.85, h));
        wrap.style.flex = '0 0 ' + h + 'px';
      }
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      splitter.classList.remove('dashed-sep-active');
      document.body.style.userSelect = '';
    };
    splitter.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);

    if (!window.SqlEditor || !window.SqlEditor.createEditable) {
      // Fallback: a plain textarea if the editor bundle failed to load.
      const ta = document.createElement('textarea');
      ta.className = 'textarea textarea-bordered h-full w-full font-mono';
      ta.placeholder = '-- Write SQL here';
      wrap.appendChild(ta);
      runAll.disabled = true;
      runCurrent.disabled = true;
      return {
        destroy() {
          window.removeEventListener('resize', sizeHost);
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        },
      };
    }

    const runAllQuery = () => this._execute(window.SqlEditor.getValue(view), opts, ctx, bar);
    const runCurrentQuery = () => this._execute(window.SqlEditor.getStatementAtCursor(view), opts, ctx, bar);
    // Remember the editor contents per context (database, and each table).
    const storageKey = this._storageKey(opts);
    const saveId = opts && opts.table ? 'tableSql' : 'dbSql';
    let draft = this._drafts.get(storageKey);
    if (!draft) {
      let text = '';
      try { text = localStorage.getItem(storageKey) || ''; } catch (e) { console.error('Failed to load SQL draft:', e); }
      draft = { text, saveId, dirty: false, timer: null };
      this._drafts.set(storageKey, draft);
    } else if (!draft.dirty) {
      draft.text = localStorage.getItem(storageKey) || '';
    }
    const initialDoc = draft.text;
    // Persist edits (debounced) so the content survives refreshes and remounts.
    const persistDoc = (text) => {
      updateEmptyState(text);
      draft.text = text;
      draft.dirty = true;
      clearTimeout(draft.timer);
      if (window.saveEnabled && !window.saveEnabled(saveId)) return;
      draft.timer = setTimeout(() => {
        try {
          localStorage.setItem(storageKey, text);
          draft.dirty = false;
        } catch (e) { console.error('Failed to save SQL draft:', e); }
      }, 250);
    };
    // Disable run/export actions while the editor is empty (nothing to run or save).
    const updateEmptyState = (text) => {
      const empty = !String(text == null ? '' : text).trim();
      runAll.disabled = empty;
      runCurrent.disabled = empty;
      exportBtn.disabled = empty;
      // Let the hosting db/table view flag its "SQL" tab when there is content.
      host.dispatchEvent(new CustomEvent('sql-content-change', { bubbles: true, detail: { hasText: !empty } }));
    };
    const view = window.SqlEditor.createEditable(wrap, initialDoc, isDark(), {}, {
      onRunAll: runAllQuery,
      onRunCurrent: runCurrentQuery,
      onChange: persistDoc,
    });
    updateEmptyState(initialDoc);
    // Let the editor fill its 40% pane and scroll internally.
    view.dom.style.height = '100%';
    view.dom.style.maxHeight = 'none';
    // Editor font size (persisted, shared across tabs) with +/- controls.
    let fontSize = parseInt(localStorage.getItem('sql-editor-font') || '', 10);
    if (!(fontSize >= 8 && fontSize <= 40)) fontSize = 14;
    const applyFont = () => {
      view.dom.style.fontSize = fontSize + 'px';
      if (view.requestMeasure) view.requestMeasure();
      try { localStorage.setItem('sql-editor-font', String(fontSize)); } catch (e) { /* ignore */ }
    };
    applyFont();
    decFont.addEventListener('click', () => { fontSize = Math.max(8, fontSize - 1); applyFont(); });
    incFont.addEventListener('click', () => { fontSize = Math.min(40, fontSize + 1); applyFont(); });
    runAll.addEventListener('click', runAllQuery);
    runCurrent.addEventListener('click', runCurrentQuery);

    // Update: open an edit modal for the selected row. The table comes from the
    // tab (table-details) or is inferred from the row's originating SQL.
    refreshBtn.addEventListener('click', () => {
      const tr = ctx.selectedRow;
      if (!tr || !tr._row) return;
      const ref = opts.table ? { schema: opts.schema || 'dbo', table: opts.table } : tr._table;
      if (!ref || !ref.table) return;
      this._openEditModal(ctx, tr._row, ref);
    });

    // Delete: confirm, then append a DELETE statement for the selected row.
    trashBtn.addEventListener('click', () => {
      const tr = ctx.selectedRow;
      if (!tr || !tr._row) return;
      const ref = opts.table ? { schema: opts.schema || 'dbo', table: opts.table } : tr._table;
      if (!ref || !ref.table) return;
      this._openDeleteModal(ctx, tr._row, ref);
    });

    // Briefly swap a toolbar button's icon to a check mark to confirm an action
    // succeeded, then restore its original icon.
    const flashCheck = (btn, icon) => {
      btn.innerHTML = '<i data-lucide="check" class="size-4"></i>';
      if (window.lucide) window.lucide.createIcons({ root: btn });
      setTimeout(() => {
        btn.innerHTML = '<i data-lucide="' + icon + '" class="size-4"></i>';
        if (window.lucide) window.lucide.createIcons({ root: btn });
      }, 1200);
    };

    // Copy the entire editor contents to the clipboard.
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(window.SqlEditor.getValue(view))
        .then(() => flashCheck(copyBtn, 'clipboard'))
        .catch(() => {});
    });

    // Export the editor contents as a .sql file named
    // "<database> - <table>-<mm-dd-hh-mm-ss>.sql".
    exportBtn.addEventListener('click', () => {
      const now = new Date();
      const p = (n) => String(n).padStart(2, '0');
      const stamp = p(now.getMonth() + 1) + '-' + p(now.getDate()) + '-' +
        p(now.getHours()) + '-' + p(now.getMinutes()) + '-' + p(now.getSeconds());
      const parts = [opts.database, opts.table].filter(Boolean).join(' - ');
      const name = (parts ? parts + '-' : '') + stamp + '.sql';
      const blob = new Blob([window.SqlEditor.getValue(view)], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      flashCheck(exportBtn, 'download');
    });

    // Load a .sql file's contents into the editor.
    loadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        window.SqlEditor.setValue(view, String(reader.result || ''));
        ctx.persist();
        fileInput.value = '';
        flashCheck(loadBtn, 'upload');
      };
      reader.readAsText(file);
    });

    // Results-navigation overlay, anchored to the editor's bottom-right corner.
    // Shown only when a run produced multiple result sets; its buttons jump the
    // results scrollbar from one result to the next/previous.
    const overlay = document.createElement('div');
    overlay.className = 'absolute bottom-2 right-2 z-20 hidden items-center gap-1 rounded-lg ' +
      'border border-base-300 bg-base-100/90 p-1 shadow-lg backdrop-blur';
    const navPrev = document.createElement('button');
    navPrev.type = 'button';
    navPrev.className = 'btn btn-xs btn-ghost';
    navPrev.textContent = '‹';
    navPrev.title = 'Previous result';
    const navLabel = document.createElement('span');
    navLabel.className = 'px-1 text-xs tabular-nums text-base-content/70';
    navLabel.textContent = '1 / 1';
    const navNext = document.createElement('button');
    navNext.type = 'button';
    navNext.className = 'btn btn-xs btn-ghost';
    navNext.textContent = '›';
    navNext.title = 'Next result';
    overlay.append(navPrev, navLabel, navNext);
    wrap.appendChild(overlay);

    const ctx = { results, sections: [], current: 0, refreshBtn, trashBtn, selectedRow: null, opts, view, editMeta: null };
    // Result view mode: 'table' (default) or 'json'. Persisted across mounts.
    const viewKey = opts && opts.tabId && window.tabKey ? window.tabKey(opts.tabId, 'sql-result-view') : 'sql-result-view';
    ctx.viewMode = localStorage.getItem(viewKey) === 'json' ? 'json' : 'table';
    ctx.lastResult = null;
    // Per-result-set filter/sort state (rebuilt on each render, persisted so it
    // survives refreshes/remounts alongside the cached result).
    ctx._setStates = [];
    const resultKey = storageKey + ':result';
    // Persist the last result (data + SQL) and the current filter/sort state so
    // the grid can be restored after a refresh without re-running the query.
    ctx.persistResult = () => {
      if (window.saveEnabled && !window.saveEnabled(saveId)) return;
      try {
        if (!ctx.lastResult) { localStorage.removeItem(resultKey); return; }
        const filters = ctx._setStates.map(s => (s ? {
          colFilters: s.colFilters,
          sortCol: s.sortState.col,
          sortDir: s.sortState.dir,
          hidden: [...s.hidden],
        } : null));
        localStorage.setItem(resultKey, JSON.stringify({
          d: ctx.lastResult.d,
          sql: ctx.lastResult.sql,
          filters,
        }));
      } catch (e) { /* ignore quota/serialization errors */ }
    };
    // Reflect the active view mode on the toolbar toggle buttons.
    const updateViewButtons = () => {
      tableViewBtn.classList.toggle('btn-active', ctx.viewMode === 'table');
      jsonViewBtn.classList.toggle('btn-active', ctx.viewMode === 'json');
    };
    // Switch result view mode: JSON uses a side-by-side (vertical) split, table
    // uses the stacked (horizontal) layout. Re-renders the last result set.
    const setViewMode = (mode) => {
      if (mode === ctx.viewMode) return;
      ctx.viewMode = mode;
      try { localStorage.setItem(viewKey, mode); } catch (e) { /* ignore */ }
      vertical = mode === 'json';
      applyOrientation();
      updateViewButtons();
      if (view.requestMeasure) view.requestMeasure();
      if (ctx.lastResult) this._showResults(ctx, ctx.lastResult.d, ctx.lastResult.sql);
    };
    tableViewBtn.addEventListener('click', () => setViewMode('table'));
    jsonViewBtn.addEventListener('click', () => setViewMode('json'));
    // Apply the persisted view mode on first mount.
    vertical = ctx.viewMode === 'json';
    applyOrientation();
    updateViewButtons();
    // Persists the editor contents for this context's storage key.
    ctx.persist = () => {
      if (window.saveEnabled && !window.saveEnabled(saveId)) return;
      try { localStorage.setItem(storageKey, window.SqlEditor.getValue(view)); } catch (e) { /* ignore */ }
    };
    // Selects a single result row (clearing any previous selection) and enables
    // the update/delete buttons. Passing null clears the selection.
    ctx.selectRow = (tr) => {
      if (ctx.selectedRow) ctx.selectedRow.classList.remove('!bg-primary', '!text-primary-content');
      ctx.selectedRow = tr;
      if (tr) tr.classList.add('!bg-primary', '!text-primary-content');
      const canEdit = !!(tr && (opts.table || (tr._table && tr._table.table)));
      refreshBtn.disabled = !canEdit;
      trashBtn.disabled = !tr;
    };
    const goTo = (idx) => {
      const secs = ctx.sections;
      if (!secs.length) return;
      ctx.current = Math.max(0, Math.min(secs.length - 1, idx));
      const sec = secs[ctx.current];
      const top = sec.getBoundingClientRect().top - results.getBoundingClientRect().top + results.scrollTop;
      results.scrollTo({ top, behavior: 'auto' });
      navLabel.textContent = (ctx.current + 1) + ' / ' + secs.length;
    };
    navPrev.addEventListener('click', () => goTo(ctx.current - 1));
    navNext.addEventListener('click', () => goTo(ctx.current + 1));
    // Keep the counter in sync as the user scrolls the results manually.
    results.addEventListener('scroll', () => {
      const secs = ctx.sections;
      if (secs.length < 2) return;
      const rTop = results.getBoundingClientRect().top;
      let idx = 0;
      secs.forEach((s, i) => { if (s.getBoundingClientRect().top - rTop <= 8) idx = i; });
      ctx.current = idx;
      navLabel.textContent = (idx + 1) + ' / ' + secs.length;
    });
    // Called by _showResults to reflect the latest run.
    ctx.updateOverlay = () => {
      const n = ctx.sections.length;
      ctx.current = 0;
      if (n > 1) {
        overlay.classList.remove('hidden');
        overlay.classList.add('flex');
        navLabel.textContent = '1 / ' + n;
      } else {
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
      }
    };

    // Keep the editor theme in sync with the app's light/dark theme.
    const observer = new MutationObserver(() => window.SqlEditor.setDark(view, isDark()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // Routine buttons: each opens a filterable list; picking one shows its definition in a modal.
    const openDefinition = async (item, cat, svg) => {
      try {
        const res = await fetch('/api/view-definition', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ connectionString: opts.cs, database: opts.database, schema: item.schemaName || '', view: item.name }),
        });
        const d = await res.json();
        if (!d || !d.ok) { this._showError(results, (d && d.error) || 'Failed to load definition.'); return; }
        this._openDefinitionModal(ctx, item, cat, svg, d.definition || '');
      } catch (e) {
        this._showError(results, (e && e.message) || 'Failed to load definition.');
      }
    };
    const closeRoutineMenus = (except) => routineGroup.querySelectorAll('details').forEach(dd => { if (dd !== except) dd.open = false; });
    const onRoutineOutside = (e) => { if (!routineGroup.contains(e.target)) closeRoutineMenus(null); };
    document.addEventListener('mousedown', onRoutineOutside);
    const renderRoutines = (cats) => {
      routineGroup.innerHTML = '';
      this._routineDefs.forEach(([cat, svg]) => {
        const items = (cats && cats[cat]) || [];
        if (!items.length) return;
        const dd = document.createElement('details');
        dd.className = 'dropdown';
        const sum = document.createElement('summary');
        sum.className = 'btn btn-sm btn-ghost gap-1 px-2';
        sum.title = cat;
        sum.innerHTML = svg;
        const badge = document.createElement('span');
        badge.className = 'badge badge-xs badge-neutral';
        badge.textContent = String(items.length);
        sum.appendChild(badge);
        const panel = document.createElement('div');
        panel.className = 'dropdown-content z-50 mt-1 w-72 rounded-box border border-base-300 bg-base-100 p-2 shadow';
        const filter = document.createElement('input');
        filter.type = 'search';
        filter.className = 'input input-xs input-bordered w-full mb-1';
        filter.placeholder = 'Filter ' + cat.toLowerCase() + '…';
        const list = document.createElement('ul');
        list.className = 'menu menu-xs w-full max-h-72 overflow-auto flex-nowrap p-0';
        const renderList = () => {
          list.innerHTML = '';
          const q = filter.value.trim().toLowerCase();
          items.filter(it => !q || it.name.toLowerCase().includes(q)).forEach(it => {
            const li = document.createElement('li');
            const a = document.createElement('a');
            a.textContent = (it.schemaName ? it.schemaName + '.' : '') + it.name;
            a.title = 'Show definition';
            a.addEventListener('click', () => { dd.open = false; openDefinition(it, cat, svg); });
            li.appendChild(a);
            list.appendChild(li);
          });
        };
        filter.addEventListener('input', renderList);
        renderList();
        panel.append(filter, list);
        dd.append(sum, panel);
        dd.addEventListener('toggle', () => { if (dd.open) { closeRoutineMenus(dd); filter.focus(); } });
        routineGroup.appendChild(dd);
      });
    };
    fetch('/api/routines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionString: opts.cs, database: opts.database }),
    }).then(r => r.json()).then(d => { if (d && d.ok) renderRoutines(d.categories); }).catch(() => {});

    // Load the completion schema (tables/columns) for the active database.
    try {
      const res = await fetch('/api/schema', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionString: opts.cs, database: opts.database }),
      });
      const d = await res.json();
      if (d && d.ok && d.schema) window.SqlEditor.setSchema(view, d.schema);
    } catch { /* completions are best-effort */ }

    // Restore the last result (and its filters/sort) from a previous session so
    // it survives a refresh without needing to re-run the query.
    try {
      const cached = localStorage.getItem(resultKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && parsed.d) {
          ctx._restoreFilters = parsed.filters || null;
          this._showResults(ctx, parsed.d, parsed.sql || '');
          ctx._restoreFilters = null;
        }
      }
    } catch (e) { /* ignore corrupt cache */ }

    return {
      destroy() {
        window.removeEventListener('resize', sizeHost);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        observer.disconnect();
        document.removeEventListener('mousedown', onRoutineOutside);
        if (ctx.jsonEditors) { ctx.jsonEditors.forEach(e => { try { e.destroy(); } catch (x) { /* ignore */ } }); ctx.jsonEditors = []; }
        view.destroy();
      },
    };
  },

  async _execute(sql, opts, ctx, bar) {
    sql = (sql || '').trim();
    if (!sql) return;
    const results = ctx.results;
    // The update/delete buttons are driven by row selection, not the run cycle.
    const buttons = Array.from(bar.querySelectorAll('button'))
      .filter(b => b !== ctx.refreshBtn && b !== ctx.trashBtn);
    buttons.forEach(b => (b.disabled = true));
    ctx.sections = [];
    if (ctx.updateOverlay) ctx.updateOverlay();
    results.innerHTML = '<div class="flex items-center gap-3 text-base-content/60 p-2">' +
      '<span class="loading loading-spinner loading-md"></span>' +
      '<span>Running query…</span></div>';
    try {
      const res = await fetch('/api/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionString: opts.cs, database: opts.database, sql }),
      });
      const d = await res.json();
      if (!d.ok) { this._showError(results, d.error); return; }
      this._showResults(ctx, d, sql);
    } catch (e) {
      this._showError(results, (e && e.message) || 'Request failed');
    } finally {
      buttons.forEach(b => (b.disabled = false));
    }
  },

  _showError(results, message) {
    results.innerHTML = '';
    const alert = document.createElement('div');
    alert.setAttribute('role', 'alert');
    alert.className = 'alert alert-error alert-soft';
    alert.textContent = message || 'Query failed.';
    results.appendChild(alert);
  },

  // Read-only modal with a routine's definition, plus Copy and Insert-into-editor actions.
  _openDefinitionModal(ctx, item, cat, svg, sql) {
    const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark';
    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const box = document.createElement('div');
    box.className = 'modal-box w-11/12 max-w-5xl';

    const title = document.createElement('h3');
    title.className = 'text-lg font-bold mb-3 flex items-center gap-2';
    const ico = document.createElement('span');
    ico.innerHTML = svg;
    const name = document.createElement('span');
    name.textContent = (item.schemaName ? item.schemaName + '.' : '') + item.name;
    const kind = document.createElement('span');
    kind.className = 'badge badge-sm badge-ghost';
    kind.textContent = cat;
    title.append(ico, name, kind);
    box.appendChild(title);

    const host = document.createElement('div');
    host.className = 'max-h-[70vh] overflow-auto rounded-lg border border-base-300 bg-base-200';
    box.appendChild(host);
    let editor = null;
    if (!sql.trim()) {
      host.className += ' p-4 text-base-content/60';
      host.textContent = 'No definition available (it may be encrypted).';
    } else if (window.SqlEditor && window.SqlEditor.create) {
      editor = window.SqlEditor.create(host, sql, isDark());
    } else {
      const pre = document.createElement('pre');
      pre.className = 'p-4 text-sm';
      pre.textContent = sql;
      host.appendChild(pre);
    }

    const action = document.createElement('div');
    action.className = 'modal-action';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-ghost gap-1';
    copyBtn.innerHTML = '<i data-lucide="clipboard" class="size-4"></i>Copy';
    copyBtn.disabled = !sql.trim();
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(sql).then(() => {
        copyBtn.innerHTML = '<i data-lucide="check" class="size-4"></i>Copied';
        if (window.lucide) window.lucide.createIcons({ root: copyBtn });
      }).catch(() => {});
    });
    const insertBtn = document.createElement('button');
    insertBtn.type = 'button';
    insertBtn.className = 'btn btn-primary gap-1';
    insertBtn.innerHTML = '<i data-lucide="text-cursor-input" class="size-4"></i>Insert into editor';
    insertBtn.disabled = !sql.trim() || !ctx.view;
    insertBtn.addEventListener('click', () => {
      const cur = window.SqlEditor.getValue(ctx.view);
      const text = sql.replace(/\r\n/g, '\n').trim();
      window.SqlEditor.setValue(ctx.view, cur.trim() ? cur.replace(/\s*$/, '') + '\n\n' + text : text);
      if (ctx.persist) ctx.persist();
      dialog.close();
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => dialog.close());
    action.append(copyBtn, insertBtn, closeBtn);
    box.appendChild(action);

    dialog.appendChild(box);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    const bd = document.createElement('button');
    bd.textContent = 'close';
    backdrop.appendChild(bd);
    dialog.appendChild(backdrop);
    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => { if (editor) editor.destroy(); dialog.remove(); });
    if (window.lucide) window.lucide.createIcons({ root: box });
    dialog.showModal();
  },

  // Splits a SQL batch into individual statements on top-level semicolons,
  // ignoring semicolons inside quotes, [bracketed] identifiers and comments.
  _splitStatements(sql) {
    const doc = sql || '';
    const parts = [];
    let start = 0;
    let inSingle = false, inDouble = false, inBracket = false, inLine = false, inBlock = false;
    for (let i = 0; i < doc.length; i++) {
      const c = doc[i];
      const n = doc[i + 1];
      if (inLine) { if (c === '\n') inLine = false; continue; }
      if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
      if (inSingle) { if (c === "'") inSingle = false; continue; }
      if (inDouble) { if (c === '"') inDouble = false; continue; }
      if (inBracket) { if (c === ']') inBracket = false; continue; }
      if (c === '-' && n === '-') { inLine = true; i++; continue; }
      if (c === '/' && n === '*') { inBlock = true; i++; continue; }
      if (c === "'") { inSingle = true; continue; }
      if (c === '"') { inDouble = true; continue; }
      if (c === '[') { inBracket = true; continue; }
      if (c === ';') {
        const s = doc.slice(start, i).trim();
        if (s) parts.push(s);
        start = i + 1;
      }
    }
    const tail = doc.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  },

  // A highlighted (yellow) header showing the SQL that produced the result,
  // with a copy button. Doubles as a visual separator between result tables.
  // When a result `set` is given, also offers a "Copy results" (Excel/Teams) button.
  _queryHeader(sqlText, set) {
    const wrap = document.createElement('div');
    wrap.className = 'mb-2 flex items-start gap-2 rounded-lg bg-warning text-warning-content shadow-md p-2';

    const visibleSqlLines = String(sqlText || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('--'));
    const collapsedText = visibleSqlLines.join(' ');
    const expandedText = visibleSqlLines.join('\n');
    const collapsible = visibleSqlLines.length > 1;

    const pre = document.createElement('pre');
    pre.className = collapsible
      ? 'flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-bold font-mono m-0'
      : 'flex-1 overflow-auto text-sm font-bold whitespace-pre-wrap font-mono m-0';
    const code = document.createElement('code');
    code.textContent = collapsible ? collapsedText : (expandedText || String(sqlText || '').trim());
    pre.appendChild(code);

    let toggleBtn = null;
    if (collapsible) {
      toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn btn-xs btn-square';
      toggleBtn.title = 'Expand SQL';
      toggleBtn.setAttribute('aria-expanded', 'false');
      toggleBtn.innerHTML = '<i data-lucide="chevron-right" class="size-4"></i>';
      toggleBtn.addEventListener('click', () => {
        const expanded = toggleBtn.getAttribute('aria-expanded') === 'true';
        toggleBtn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        toggleBtn.title = expanded ? 'Expand SQL' : 'Collapse SQL';
        toggleBtn.innerHTML = expanded
          ? '<i data-lucide="chevron-right" class="size-4"></i>'
          : '<i data-lucide="chevron-down" class="size-4"></i>';
        code.textContent = expanded ? collapsedText : expandedText;
        pre.className = expanded
          ? 'flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-bold font-mono m-0'
          : 'flex-1 overflow-auto text-sm font-bold whitespace-pre-wrap font-mono m-0';
        if (window.lucide) window.lucide.createIcons({ root: toggleBtn });
      });
    }

    const actions = document.createElement('div');
    actions.className = 'flex shrink-0 gap-1';

    const feedback = (btn, label) => {
      const prev = btn.innerHTML;
      btn.innerHTML = '<i data-lucide="check" class="size-4"></i>';
      if (window.lucide) window.lucide.createIcons({ root: btn });
      setTimeout(() => { btn.innerHTML = prev; }, 1200);
    };

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-xs btn-square';
    copyBtn.innerHTML = '<i data-lucide="code" class="size-4"></i>';
    copyBtn.title = 'Copy the SQL';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(sqlText)
        .then(() => feedback(copyBtn, 'Copied'))
        .catch(() => { /* clipboard may be unavailable */ });
    });
    actions.appendChild(copyBtn);

    if (set && set.columns && set.columns.length) {
      const copyRes = document.createElement('button');
      copyRes.type = 'button';
      copyRes.className = 'btn btn-xs btn-square';
      copyRes.innerHTML = '<i data-lucide="table" class="size-4"></i>';
      copyRes.title = 'Copy results (paste into Excel or Teams)';
      copyRes.addEventListener('click', () => {
        this._copyResults(set).then(() => feedback(copyRes, 'Copied')).catch(() => {});
      });
      actions.appendChild(copyRes);

      const copyJson = document.createElement('button');
      copyJson.type = 'button';
      copyJson.className = 'btn btn-xs btn-square';
      copyJson.innerHTML = '<i data-lucide="braces" class="size-4"></i>';
      copyJson.title = 'Copy results as JSON';
      copyJson.addEventListener('click', () => {
        const data = set.rows.map(row => {
          const o = {};
          set.columns.forEach(c => { o[c] = row[c] === undefined ? null : row[c]; });
          return o;
        });
        navigator.clipboard.writeText(JSON.stringify(data, null, 2))
          .then(() => feedback(copyJson, 'Copied'))
          .catch(() => { /* clipboard may be unavailable */ });
      });
      actions.appendChild(copyJson);
    }

    if (toggleBtn) wrap.appendChild(toggleBtn);
    wrap.append(pre, actions);
    if (window.lucide) window.lucide.createIcons({ root: wrap });
    return wrap;
  },

  // Copies a result set to the clipboard as both an HTML table (so Excel and
  // Teams render proper cells) and tab-separated text (Excel fallback).
  async _copyResults(set) {
    const html = this._toHtml(set);
    const tsv = this._toTsv(set);
    try {
      if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([tsv], { type: 'text/plain' }),
        })]);
        return;
      }
    } catch { /* fall through to plain-text copy */ }
    await navigator.clipboard.writeText(tsv);
  },

  // Tab-separated values — pastes into Excel as separate cells.
  _toTsv(set) {
    const esc = (v) => (v === null || v === undefined ? '' : String(v))
      .replace(/\r?\n/g, ' ')
      .replace(/\t/g, ' ');
    const header = set.columns.map(esc).join('\t');
    const body = set.rows.map(row => set.columns.map(c => esc(row[c])).join('\t'));
    return [header, ...body].join('\n');
  },

  // HTML table — pastes into Excel/Teams as a formatted table.
  _toHtml(set) {
    const esc = (v) => (v === null || v === undefined ? '' : String(v))
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const head = '<tr>' + set.columns.map(c => '<th>' + esc(c) + '</th>').join('') + '</tr>';
    const body = set.rows.map(row =>
      '<tr>' + set.columns.map(c => '<td>' + esc(row[c]) + '</td>').join('') + '</tr>'
    ).join('');
    return '<table border="1" cellspacing="0" cellpadding="4"><thead>' + head +
      '</thead><tbody>' + body + '</tbody></table>';
  },

  _showResults(ctx, d, sql) {
    const results = ctx.results;
    // Tear down any JSON editors from a previous render to free resources.
    if (ctx.jsonEditors) { ctx.jsonEditors.forEach(e => { try { e.destroy(); } catch (x) { /* ignore */ } }); ctx.jsonEditors = []; }
    results.innerHTML = '';
    ctx.sections = [];
    if (ctx.selectRow) ctx.selectRow(null);
    // Remember the last result so we can re-render when the view mode changes.
    ctx.lastResult = { d, sql };
    // Reset per-result-set filter/sort state for this render.
    ctx._setStates = [];

    const sets = (d.resultSets || []).filter(s => s.columns && s.columns.length);
    const statements = this._splitStatements(sql);

    if (!sets.length) {
      const affected = (d.rowsAffected || []).reduce((a, b) => a + b, 0);
      if (sql) results.appendChild(this._queryHeader(sql));
      const info = document.createElement('div');
      info.setAttribute('role', 'alert');
      info.className = 'alert alert-success alert-soft';
      info.textContent = 'Query executed. ' + affected + ' row(s) affected.';
      results.appendChild(info);
      if (ctx.updateOverlay) ctx.updateOverlay();
      if (ctx.persistResult) ctx.persistResult();
      return;
    }

    sets.forEach((set, i) => {
      // Each result set gets its own section so the navigation overlay can
      // scroll the results pane straight to it.
      const section = document.createElement('div');
      if (i > 0) section.className = 'mt-6';

      // Show the statement that produced this result set (best-effort pairing)
      // as a highlighted separator with a copy button.
      const stmt = statements.length === sets.length
        ? statements[i]
        : (statements[i] !== undefined ? statements[i] : sql);
      if (stmt) section.appendChild(this._queryHeader(stmt, set));
      const rowRef = this._tableRef(stmt || sql);

      const meta = document.createElement('div');
      meta.className = 'mb-2 text-sm text-base-content/60';
      const label = sets.length > 1 ? 'Result ' + (i + 1) + ' — ' : '';
      meta.textContent = label + set.rows.length + ' row(s)' + (set.truncated ? ' (showing first 1000)' : '');
      section.appendChild(meta);

      // JSON view: render the result set as a read-only JSON tree instead of a
      // table. Used when the user selects the JSON toggle (side-by-side split).
      if (ctx.viewMode === 'json') {
        const jsonBox = document.createElement('div');
        jsonBox.className = 'sql-json-view rounded-lg border border-base-300';
        const data = set.rows.map(row => {
          const o = {};
          set.columns.forEach(c => { o[c] = row[c] === undefined ? null : row[c]; });
          return o;
        });
        if (typeof JSONEditor === 'undefined') {
          const pre = document.createElement('pre');
          pre.className = 'p-2 text-sm overflow-auto m-0';
          pre.textContent = JSON.stringify(data, null, 2);
          jsonBox.appendChild(pre);
        } else {
          const editor = new JSONEditor(jsonBox, {
            mode: 'view',
            mainMenuBar: true,
            navigationBar: false,
            search: true,
          });
          editor.set(data);
          if (typeof editor.expandAll === 'function') { try { editor.expandAll(); } catch (e) { /* ignore */ } }
          ctx.jsonEditors = ctx.jsonEditors || [];
          ctx.jsonEditors.push(editor);
        }
        section.appendChild(jsonBox);
        results.appendChild(section);
        ctx.sections.push(section);
        return;
      }

      const box = document.createElement('div');
      box.className = 'rounded-lg border border-base-300';
      const table = document.createElement('table');
      table.className = 'table table-zebra table-sm';

      const thead = document.createElement('thead');
      thead.className = 'sticky top-0 z-10 bg-base-200';
      const htr = document.createElement('tr');
      // Restore previously saved sort/filter state for this result set (if any).
      const savedState = ctx._restoreFilters && ctx._restoreFilters[i];
      const sortState = { col: (savedState && savedState.sortCol) || null, dir: (savedState && savedState.sortDir) || 1 };
      const colFilters = (savedState && savedState.colFilters) ? { ...savedState.colFilters } : {};
      const hidden = new Set(((savedState && savedState.hidden) || []).filter(c => set.columns.includes(c)));
      const visibleCols = () => set.columns.filter(c => !hidden.has(c));
      const ths = {};
      // Register this set's state so it can be persisted after edits.
      ctx._setStates[i] = { colFilters, sortState, hidden };

      // Client-side per-column filtering of the fetched rows only (same syntax as
      // the Data tab: contains, != value, {empty}, {notempty}, {null}, =/>/< ops).
      const filterRows = (rows) => {
        const active = Object.entries(colFilters).filter(([, v]) => v !== '');
        if (!active.length) return rows;
        return rows.filter(row => active.every(([col, val]) => this._matchFilter(row[col], val)));
      };

      // Header label mode: column name, sort arrow, and a filter toggle icon
      // (tinted when a filter is active). Clicking the th (outside the icon)
      // still sorts as before.
      const showLabel = (th, c) => {
        th.innerHTML = '';
        const inner = document.createElement('span');
        inner.className = 'flex items-center justify-between gap-2 w-full';
        const left = document.createElement('span');
        left.className = 'inline-flex items-center gap-1';
        const lbl = document.createElement('span');
        lbl.textContent = c;
        const arrow = document.createElement('span');
        arrow.className = 'text-base-content/40 text-xs';
        arrow.textContent = sortState.col === c ? (sortState.dir === 1 ? '▲' : '▼') : '';
        left.append(lbl, arrow);
        const fbtn = document.createElement('button');
        fbtn.type = 'button';
        fbtn.className = 'btn btn-ghost btn-xs btn-square';
        const active = !!colFilters[c];
        th.classList.toggle('filter-col', active);
        th.classList.toggle('filter-col-top', active);
        if (active) {
          const badge = document.createElement('span');
          badge.className = 'badge badge-warning badge-sm cursor-pointer whitespace-nowrap max-w-48 truncate font-normal';
          badge.textContent = this._describeFilter(colFilters[c]);
          badge.title = 'Filter: ' + badge.textContent + ' (click to edit)';
          badge.addEventListener('click', (e) => { e.stopPropagation(); showInput(th, c); });
          left.appendChild(badge);
        }
        fbtn.title = active ? ('Filter: ' + this._describeFilter(colFilters[c])) : 'Filter this column';
        fbtn.innerHTML = '<i data-lucide="filter" class="size-3' + (active ? ' text-primary' : '') + '"></i>';
        fbtn.addEventListener('click', (e) => { e.stopPropagation(); showInput(th, c); });
        const right = document.createElement('span');
        right.className = 'inline-flex items-center gap-1';
        if (active) {
          const clr = document.createElement('button');
          clr.type = 'button';
          clr.className = 'btn btn-ghost btn-xs btn-square';
          clr.title = 'Clear filter';
          clr.innerHTML = '<i data-lucide="filter-x" class="size-3 text-error"></i>';
          clr.addEventListener('click', (e) => { e.stopPropagation(); delete colFilters[c]; showLabel(th, c); renderRows(); });
          right.appendChild(clr);
        } else {
          right.appendChild(fbtn);
        }
        inner.append(left, right);
        th.appendChild(inner);
        th._arrow = arrow;
        if (window.lucide) window.lucide.createIcons({ root: th });
      };

      // Header input mode: a text field to type a filter value plus an X to
      // cancel. Enter applies the filter; X (or Escape) exits, clearing any
      // active filter for the column.
      const showInput = (th, c) => {
        th.innerHTML = '';
        const inner = document.createElement('span');
        inner.className = 'flex w-full items-center gap-1';
        inner.addEventListener('click', (e) => e.stopPropagation());
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'input input-xs input-bordered flex-1';
        input.style.minWidth = '10rem';
        input.placeholder = 'Filter…';
        input.title = 'Contains text, or =, >, <, >=, <= value';
        const current = colFilters[c] || '';
        input.value = current;
        const apply = (val) => {
          if (val) colFilters[c] = val; else delete colFilters[c];
          showLabel(th, c);
          renderRows();
        };
        const mode = document.createElement('select');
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
        mode.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Escape') x.click();
        });
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'btn btn-ghost btn-xs btn-square';
        x.title = 'Cancel filter';
        x.innerHTML = '<i data-lucide="x" class="size-3.5"></i>';
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            const val = input.value.trim();
            apply(mode.value === 'neq' && val ? '!=' + val : val);
          } else if (e.key === 'Escape') {
            const had = !!colFilters[c];
            delete colFilters[c];
            showLabel(th, c);
            if (had) renderRows();
          }
        });
        x.addEventListener('click', (e) => {
          e.stopPropagation();
          const had = !!colFilters[c];
          delete colFilters[c];
          showLabel(th, c);
          if (had) renderRows();
        });
        inner.append(mode, input, x);
        th.appendChild(inner);
        if (window.lucide) window.lucide.createIcons({ root: th });
        if (mode.value.startsWith('{')) mode.focus();
        else input.focus();
      };

      set.columns.forEach(c => {
        const th = document.createElement('th');
        th.className = 'bg-base-200 cursor-pointer select-none hover:bg-base-300';
        ths[c] = th;
        th.addEventListener('click', () => {
          if (sortState.col === c) {
            sortState.dir = -sortState.dir;
          } else {
            sortState.col = c;
            sortState.dir = 1;
          }
          Object.keys(ths).forEach(k => showLabel(ths[k], k));
          renderRows();
        });
        showLabel(th, c);
      });
      const renderHead = () => {
        htr.innerHTML = '';
        visibleCols().forEach(c => htr.appendChild(ths[c]));
      };
      renderHead();
      thead.appendChild(htr);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      const compare = (a, b) => {
        const av = a[sortState.col];
        const bv = b[sortState.col];
        const an = av === null || av === undefined || av === '';
        const bn = bv === null || bv === undefined || bv === '';
        if (an && bn) return 0;
        if (an) return 1;
        if (bn) return -1;
        const na = Number(av), nb = Number(bv);
        if (!Number.isNaN(na) && !Number.isNaN(nb) && av !== true && bv !== true) {
          return (na - nb) * sortState.dir;
        }
        return String(av).localeCompare(String(bv)) * sortState.dir;
      };
      const renderRows = () => {
        if (ctx.selectRow) ctx.selectRow(null);
        tbody.innerHTML = '';
        if (ctx.persistResult) ctx.persistResult();
        let rows = filterRows(set.rows);
        if (sortState.col) rows = rows.slice().sort(compare);
        rows.forEach((row, ri) => {
          const tr = document.createElement('tr');
          tr.className = 'hover:bg-base-300 cursor-pointer';
          tr._row = row;
          tr._table = rowRef;
          visibleCols().forEach(c => {
            const td = document.createElement('td');
            td.className = 'max-w-xs break-words whitespace-normal' +
              (colFilters[c] ? ' filter-col' + (ri === rows.length - 1 ? ' filter-col-bottom' : '') : '');
            const v = row[c];
            if (v === null || v === undefined) {
              const n = document.createElement('span');
              n.className = 'italic text-base-content/40 select-none';
              n.textContent = 'NULL';
              td.appendChild(n);
            } else {
              td.textContent = String(v);
            }
            tr.appendChild(td);
          });
          tr.addEventListener('click', () => {
            ctx.selectRow(ctx.selectedRow === tr ? null : tr);
          });
          tbody.appendChild(tr);
        });
      };
      renderRows();
      // Same rule as the Data tab: the column chooser only appears for wide results.
      if (set.columns.length > 5) {
        meta.classList.add('flex', 'items-center', 'gap-3');
        meta.appendChild(this._columnChooser(set.columns, hidden, () => { renderHead(); renderRows(); }));
      }
      table.appendChild(tbody);
      box.appendChild(table);
      if (window.enableCellCrosshair) window.enableCellCrosshair(table);
      section.appendChild(box);
      results.appendChild(section);
      ctx.sections.push(section);
    });

    if (ctx.updateOverlay) ctx.updateOverlay();
    if (ctx.persistResult) ctx.persistResult();
  },

  // Maps a SQL Server type name to the best-fit HTML input type.
  _inputTypeFor(sqlType) {
    const t = String(sqlType || '').toLowerCase();
    if (['bit'].includes(t)) return 'checkbox';
    if (['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric',
      'float', 'real', 'money', 'smallmoney'].includes(t)) return 'number';
    if (['date'].includes(t)) return 'date';
    if (['time'].includes(t)) return 'time';
    if (['datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(t)) return 'datetime-local';
    return 'text';
  },

  // Formats a JS value as a SQL literal for the given SQL Server type.
  _sqlLiteral(value, sqlType) {
    if (value === null || value === undefined || value === '') return 'NULL';
    const t = String(sqlType || '').toLowerCase();
    if (t === 'bit') return value ? '1' : '0';
    const numeric = ['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric',
      'float', 'real', 'money', 'smallmoney'];
    if (numeric.includes(t) && value !== '' && !isNaN(Number(value))) return String(Number(value));
    return "'" + String(value).replace(/'/g, "''") + "'";
  },

  _qid(name) { return '[' + String(name).replace(/]/g, ']]') + ']'; },

  // "Columns (visible/total)" dropdown with a filter box and per-column
  // checkboxes; mutates `hidden` and calls onChange so the grid re-renders.
  _columnChooser(columns, hidden, onChange) {
    const dd = document.createElement('details');
    dd.className = 'dropdown';
    const sum = document.createElement('summary');
    sum.className = 'btn btn-xs btn-outline';
    const updateLabel = () => { sum.textContent = 'Columns (' + (columns.length - hidden.size) + '/' + columns.length + ')'; };
    updateLabel();
    const panel = document.createElement('div');
    panel.className = 'dropdown-content z-50 mt-1 w-64 rounded-box border border-base-300 bg-base-100 p-2 shadow';
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.className = 'input input-xs input-bordered w-full mb-1';
    filter.placeholder = 'Filter columns…';
    const allLabel = document.createElement('label');
    allLabel.className = 'flex items-center gap-2 px-1 py-1 text-sm font-semibold cursor-pointer';
    const allCb = document.createElement('input');
    allCb.type = 'checkbox';
    allCb.className = 'checkbox checkbox-xs';
    const allText = document.createElement('span');
    allText.textContent = 'Select all';
    allLabel.append(allCb, allText);
    const list = document.createElement('div');
    list.className = 'max-h-64 overflow-auto';
    const syncAll = () => {
      allCb.checked = hidden.size === 0;
      allCb.indeterminate = hidden.size > 0 && hidden.size < columns.length;
    };
    const renderList = () => {
      list.innerHTML = '';
      const q = filter.value.trim().toLowerCase();
      columns.filter(c => !q || c.toLowerCase().includes(q)).forEach(c => {
        const l = document.createElement('label');
        l.className = 'flex items-center gap-2 px-1 py-0.5 text-sm cursor-pointer rounded hover:bg-base-200';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'checkbox checkbox-xs';
        cb.checked = !hidden.has(c);
        cb.addEventListener('change', () => {
          if (cb.checked) hidden.delete(c); else hidden.add(c);
          updateLabel(); syncAll(); onChange();
        });
        const name = document.createElement('span');
        name.textContent = c;
        l.append(cb, name);
        list.appendChild(l);
      });
    };
    // Unchecking "Select all" keeps the first column so the grid never ends up empty.
    allCb.addEventListener('change', () => {
      hidden.clear();
      if (!allCb.checked) columns.slice(1).forEach(c => hidden.add(c));
      updateLabel(); renderList(); syncAll(); onChange();
    });
    filter.addEventListener('input', renderList);
    renderList();
    syncAll();
    panel.append(filter, allLabel, list);
    dd.append(sum, panel);
    const onDoc = (e) => { if (!dd.contains(e.target)) dd.open = false; };
    dd.addEventListener('toggle', () => {
      if (dd.open) { document.addEventListener('mousedown', onDoc); filter.focus(); }
      else document.removeEventListener('mousedown', onDoc);
    });
    return dd;
  },

  // Human-readable form of a column filter (shown in the header badge).
  _describeFilter(v) {
    if (v === '{empty}') return 'is empty';
    if (v === '{notempty}') return 'is not empty';
    if (v === '{null}') return 'is NULL';
    const neq = String(v).match(/^(?:!=|<>|!)\s*(.*)$/);
    return neq ? 'not equal to "' + neq[1] + '"' : String(v);
  },

  // Tests one cell against a column filter; mirrors the Data tab's server-side semantics.
  _matchFilter(cell, f) {
    const isNull = cell === null || cell === undefined;
    const s = isNull ? '' : String(cell);
    if (f === '{null}') return isNull;
    if (f === '{empty}') return isNull || s === '';
    if (f === '{notempty}') return !isNull && s !== '';
    const neq = f.match(/^(?:!=|<>|!)\s*(.*)$/);
    if (neq) return isNull || s.toLowerCase() !== neq[1].toLowerCase();
    const cmp = f.match(/^(>=|<=|>|<|=)\s*(.+)$/);
    if (cmp) {
      if (isNull) return false;
      const a = Number(s), b = Number(cmp[2]);
      const num = s.trim() !== '' && !Number.isNaN(a) && !Number.isNaN(b);
      const x = num ? a : s.toLowerCase();
      const y = num ? b : cmp[2].toLowerCase();
      switch (cmp[1]) {
        case '>=': return x >= y;
        case '<=': return x <= y;
        case '>': return x > y;
        case '<': return x < y;
        default: return x === y;
      }
    }
    return s.toLowerCase().includes(f.toLowerCase());
  },

  // Builds a localStorage key unique to the tab's context: the database, and —
  // for a table tab — the individual schema.table. This keeps each context's
  // SQL scratch contents separate and restores them after a refresh/remount.
  _storageKey(opts) {
    const db = (opts && opts.database) || '';
    const scope = opts && opts.table
      ? 't:' + (opts.schema || 'dbo') + '.' + opts.table
      : 'db';
    const key = 'sql-tab:' + db + ':' + scope;
    return opts && opts.tabId && window.tabKey ? window.tabKey(opts.tabId, key) : key;
  },

  // Fetches (and caches per table) the column types + FK option lists needed to
  // build edit/delete statements. Returns the metadata or null on failure.
  async _loadEditMeta(ctx, schema, table) {
    const opts = ctx.opts;
    const cacheKey = schema + '.' + table;
    ctx.editMetaByTable = ctx.editMetaByTable || {};
    if (!ctx.editMetaByTable[cacheKey]) {
      try {
        const res = await fetch('/api/edit-meta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            connectionString: opts.cs, database: opts.database,
            schema: schema, table: table,
          }),
        });
        const d = await res.json();
        if (!d.ok) throw new Error(d.error || 'Failed to load table metadata');
        ctx.editMetaByTable[cacheKey] = d;
      } catch (e) {
        this._showError(ctx.results, (e && e.message) || 'Failed to load table metadata');
        return null;
      }
    }
    return ctx.editMetaByTable[cacheKey];
  },

  // Opens a modal to edit the selected row. Fields respect the column type;
  // foreign-key columns become selects populated from the referenced column.
  // The Update button appends the generated UPDATE statement to the editor.
  // `ref` = { schema, table } identifies the table to edit.
  async _openEditModal(ctx, row, ref) {
    const opts = ctx.opts;
    const schema = (ref && ref.schema) || opts.schema || 'dbo';
    const table = (ref && ref.table) || opts.table;
    if (!table) return;
    const meta = await this._loadEditMeta(ctx, schema, table);
    if (!meta) return;
    const colByName = {};
    (meta.columns || []).forEach(c => { colByName[c.name] = c; });
    const fkByName = {};
    (meta.fkOptions || []).forEach(f => { fkByName[f.column] = f; });

    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const boxDiv = document.createElement('div');
    boxDiv.className = 'modal-box max-w-2xl';
    const title = document.createElement('h3');
    title.className = 'text-lg font-bold mb-4';
    title.textContent = 'Edit row — ' + table;
    boxDiv.appendChild(title);

    const form = document.createElement('div');
    form.className = 'grid grid-cols-1 gap-3';
    const inputs = {}; // column -> { el, type }

    Object.keys(row).forEach(col => {
      const colMeta = colByName[col];
      const sqlType = colMeta ? colMeta.type : '';
      const val = row[col];

      const field = document.createElement('label');
      field.className = 'form-control w-full';
      const lbl = document.createElement('div');
      lbl.className = 'label py-1';
      const lblText = document.createElement('span');
      lblText.className = 'label-text font-medium';
      lblText.textContent = col + (sqlType ? ' (' + sqlType + ')' : '');
      lbl.appendChild(lblText);
      field.appendChild(lbl);

      const fk = fkByName[col];
      if (fk) {
        const sel = document.createElement('select');
        sel.className = 'select select-bordered select-sm w-full';
        const empty = document.createElement('option');
        empty.value = '';
        empty.textContent = '(null)';
        sel.appendChild(empty);
        (fk.values || []).forEach(v => {
          const o = document.createElement('option');
          o.value = String(v);
          o.textContent = String(v);
          if (val !== null && val !== undefined && String(val) === String(v)) o.selected = true;
          sel.appendChild(o);
        });
        field.appendChild(sel);
        inputs[col] = { el: sel, type: sqlType, fk: true };
      } else {
        const inputType = this._inputTypeFor(sqlType);
        if (inputType === 'checkbox') {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'toggle toggle-sm';
          cb.checked = val === true || val === 1 || val === '1';
          field.appendChild(cb);
          inputs[col] = { el: cb, type: sqlType, checkbox: true };
        } else {
          const inp = document.createElement('input');
          inp.type = inputType;
          inp.className = 'input input-bordered input-sm w-full';
          inp.value = val === null || val === undefined ? '' : String(val);
          field.appendChild(inp);
          inputs[col] = { el: inp, type: sqlType };
        }
      }
      form.appendChild(field);
    });
    boxDiv.appendChild(form);

    const action = document.createElement('div');
    action.className = 'modal-action';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => dialog.close());
    const updateBtn = document.createElement('button');
    updateBtn.type = 'button';
    updateBtn.className = 'btn btn-primary';
    updateBtn.textContent = 'Update';
    updateBtn.addEventListener('click', () => {
      const sql = this._buildUpdateSql(row, inputs, colByName, schema, table);
      if (sql) {
        const cur = window.SqlEditor.getValue(ctx.view);
        const next = cur.trim() ? cur.replace(/\s*$/, '') + '\n\n' + sql : sql;
        window.SqlEditor.setValue(ctx.view, next);
        if (ctx.persist) ctx.persist();
      }
      dialog.close();
    });
    action.append(closeBtn, updateBtn);
    boxDiv.appendChild(action);

    dialog.appendChild(boxDiv);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    const bd = document.createElement('button');
    bd.textContent = 'close';
    backdrop.appendChild(bd);
    dialog.appendChild(backdrop);

    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    dialog.showModal();
  },

  // Builds an UPDATE statement from the edited inputs. The WHERE clause uses the
  // primary-key columns (or all original values if the table has no PK).
  _buildUpdateSql(row, inputs, colByName, schema, table) {
    const pkCols = Object.values(colByName).filter(c => c.isPrimaryKey).map(c => c.name);
    const whereCols = pkCols.length ? pkCols : Object.keys(row);
    const setCols = Object.keys(inputs).filter(c => !whereCols.includes(c) || !pkCols.length);

    const readInput = (info) => {
      if (info.checkbox) return info.el.checked ? 1 : 0;
      const v = info.el.value;
      return v === '' ? null : v;
    };

    const setParts = setCols.map(col => {
      const info = inputs[col];
      const type = (colByName[col] && colByName[col].type) || info.type;
      return '    ' + this._qid(col) + ' = ' + this._sqlLiteral(readInput(info), type);
    });
    const whereParts = whereCols.map(col => {
      const type = colByName[col] ? colByName[col].type : '';
      return this._qid(col) + ' = ' + this._sqlLiteral(row[col], type);
    });
    if (!setParts.length) return '';
    return 'UPDATE ' + this._qid(schema) + '.' + this._qid(table) + '\nSET\n' +
      setParts.join(',\n') + '\nWHERE ' + whereParts.join(' AND ') + ';';
  },

  // Confirms deletion of the selected row, then appends a DELETE statement to
  // the editor. The WHERE clause uses the primary key (or all original values).
  async _openDeleteModal(ctx, row, ref) {
    const opts = ctx.opts;
    const schema = (ref && ref.schema) || opts.schema || 'dbo';
    const table = (ref && ref.table) || opts.table;
    if (!table) return;
    const meta = await this._loadEditMeta(ctx, schema, table);
    if (!meta) return;
    const colByName = {};
    (meta.columns || []).forEach(c => { colByName[c.name] = c; });
    const sql = this._buildDeleteSql(row, colByName, schema, table);
    if (!sql) return;

    const dialog = document.createElement('dialog');
    dialog.className = 'modal';
    const boxDiv = document.createElement('div');
    boxDiv.className = 'modal-box';
    const title = document.createElement('h3');
    title.className = 'text-lg font-bold text-error flex items-center gap-2';
    title.innerHTML = '<i data-lucide="trash" class="size-5"></i>Delete record';
    boxDiv.appendChild(title);
    const msg = document.createElement('p');
    msg.className = 'py-4';
    msg.textContent = 'This will permanently delete the selected record from ' + table +
      '. This action cannot be undone. Continue?';
    boxDiv.appendChild(msg);
    const pre = document.createElement('pre');
    pre.className = 'rounded-lg bg-base-200 p-2 text-xs overflow-auto font-mono';
    pre.textContent = sql;
    boxDiv.appendChild(pre);

    const action = document.createElement('div');
    action.className = 'modal-action';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn';
    closeBtn.textContent = 'Cancel';
    closeBtn.addEventListener('click', () => dialog.close());
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-error';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      const cur = window.SqlEditor.getValue(ctx.view);
      const next = cur.trim() ? cur.replace(/\s*$/, '') + '\n\n' + sql : sql;
      window.SqlEditor.setValue(ctx.view, next);
      if (ctx.persist) ctx.persist();
      dialog.close();
    });
    action.append(closeBtn, delBtn);
    boxDiv.appendChild(action);

    dialog.appendChild(boxDiv);
    const backdrop = document.createElement('form');
    backdrop.method = 'dialog';
    backdrop.className = 'modal-backdrop';
    const bd = document.createElement('button');
    bd.textContent = 'close';
    backdrop.appendChild(bd);
    dialog.appendChild(backdrop);

    document.body.appendChild(dialog);
    dialog.addEventListener('close', () => dialog.remove());
    if (window.lucide) window.lucide.createIcons({ root: boxDiv });
    dialog.showModal();
  },

  // Builds a DELETE statement for one row. The WHERE clause uses the primary-key
  // columns (or all original values if the table has no PK).
  _buildDeleteSql(row, colByName, schema, table) {
    const pkCols = Object.values(colByName).filter(c => c.isPrimaryKey).map(c => c.name);
    const whereCols = pkCols.length ? pkCols : Object.keys(row);
    const whereParts = whereCols.map(col => {
      const type = colByName[col] ? colByName[col].type : '';
      return this._qid(col) + ' = ' + this._sqlLiteral(row[col], type);
    });
    if (!whereParts.length) return '';
    return 'DELETE FROM ' + this._qid(schema) + '.' + this._qid(table) +
      '\nWHERE ' + whereParts.join(' AND ') + ';';
  },

  // Best-effort parse of the primary table from a SELECT statement's FROM
  // clause. Returns { schema, table } or null. Handles [..], "..", `..` quoting
  // and optional schema/db qualification.
  _tableRef(sql) {
    if (!sql) return null;
    const m = /\bfrom\s+((?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$#]+)(?:\s*\.\s*(?:\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$#]+))*)/i.exec(sql);
    if (!m) return null;
    const parts = m[1].split('.').map(p =>
      p.trim().replace(/^[[\"`]/, '').replace(/[\]\"`]$/, '').trim()
    ).filter(Boolean);
    if (!parts.length) return null;
    const table = parts[parts.length - 1];
    const schema = parts.length >= 2 ? parts[parts.length - 2] : 'dbo';
    return { schema, table };
  },
};
