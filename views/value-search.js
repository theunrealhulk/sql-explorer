// "Search values" popup: finds a text in every column of every table of the
// selected databases and lists the matches.
(function () {
  let search = null; // { cs, dialog, abort } kept so results survive closing the popup

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  // Hashed so the connection string (with its password) is not copied into another key.
  const selectionKey = cs => {
    let hash = 0;
    for (let i = 0; i < cs.length; i++) hash = (Math.imul(hash, 31) + cs.charCodeAt(i)) | 0;
    return 'sql-explorer-search-skip:' + (hash >>> 0).toString(36);
  };
  // Unchecked names are saved, so databases added later start checked.
  const loadSkipped = cs => {
    try { return new Set(JSON.parse(localStorage.getItem(selectionKey(cs)) || '[]')); }
    catch (e) { return new Set(); }
  };
  const saveSkipped = (cs, names) => {
    try { localStorage.setItem(selectionKey(cs), JSON.stringify(names)); } catch (e) { /* ignore */ }
  };

  // The same "row" popup used by Ctrl+click on a foreign key.
  function openRow(cs, database, hit, column, value) {
    const proto = customElements.get('table-details').prototype;
    const context = {
      cs, database, tabId: activeTabId, schema: hit.schemaName, table: hit.tableName,
      api: proto.api, nullableColumns: proto.nullableColumns,
      onNavigate: () => search && search.dialog.close(),
    };
    proto.openReferenceModal.call(context, [{
      schemaName: hit.schemaName, tableName: hit.tableName, columnName: column, row: hit.row,
    }], value);
  }

  function build(cs, names) {
    const dialog = element('dialog', 'modal');
    const box = element('div', 'modal-box');
    box.style.cssText = 'width:min(64rem,94vw);max-width:none;height:90vh;display:flex;flex-direction:column;gap:.75rem;overflow:hidden;';
    const state = { cs, names, dialog, abort: null };

    const title = element('h3', 'text-lg font-bold', 'Search values');
    const form = element('form', 'flex items-center gap-2');
    const input = element('input', 'input input-bordered grow');
    input.type = 'search';
    input.maxLength = 200;
    input.placeholder = 'Text to find in every column of every table';
    input.setAttribute('aria-label', 'Text to find');
    const button = element('button', 'btn btn-primary');
    button.type = 'submit';
    const stop = element('button', 'btn btn-outline');
    stop.type = 'button';
    stop.append(icon('square'), 'Stop');
    stop.addEventListener('click', () => state.abort.abort());
    const setButton = running => {
      button.disabled = running;
      // Disabled buttons ignore the pointer by default, which would hide the cursor.
      button.style.cssText = running ? 'pointer-events:auto;cursor:not-allowed;' : '';
      button.replaceChildren(running ? element('span', 'loading loading-spinner loading-sm') : icon('search'), 'Find');
      stop.hidden = !running;
      refreshIcons();
    };
    form.append(input, button, stop);
    const skipped = loadSkipped(cs);

    const list = element('div');
    list.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:.5rem 1rem;max-height:30vh;overflow-y:auto;flex-shrink:0;';
    const databaseRows = names.map(name => {
      const item = element('div');
      const label = element('label', 'flex items-center gap-2 cursor-pointer');
      const checkbox = element('input', 'checkbox checkbox-sm');
      checkbox.type = 'checkbox';
      checkbox.checked = !skipped.has(name);
      checkbox.addEventListener('change', () => selectionChanged());
      const caption = element('span', 'truncate font-bold', name);
      caption.title = name;
      label.append(checkbox, caption);
      const progress = element('progress', 'progress w-full');
      const status = element('div', 'text-xs opacity-70');
      progress.hidden = status.hidden = true;
      item.append(label, progress, status);
      list.appendChild(item);
      return { name, checkbox, progress, status };
    });

    const allLabel = element('label', 'flex items-center gap-2 cursor-pointer self-start');
    const all = element('input', 'checkbox checkbox-sm');
    all.type = 'checkbox';
    allLabel.append(all, element('span', 'font-bold', 'All databases'));
    const syncAll = () => {
      const checked = databaseRows.filter(row => row.checkbox.checked).length;
      all.checked = checked === databaseRows.length;
      all.indeterminate = checked > 0 && !all.checked;
    };
    const selectionChanged = () => {
      syncAll();
      saveSkipped(cs, databaseRows.filter(row => !row.checkbox.checked).map(row => row.name));
    };
    all.addEventListener('change', () => {
      databaseRows.forEach(row => { row.checkbox.checked = all.checked; });
      selectionChanged();
    });
    syncAll();

    const summary = element('div', 'text-sm');
    summary.setAttribute('role', 'status');
    const results = element('div', 'overflow-auto');
    results.style.cssText = 'flex:1;min-height:0;';
    const table = element('table', 'table table-zebra table-sm table-pin-rows');
    const headRow = table.createTHead().insertRow();
    ['Database', 'Table name', 'Column name', 'Match value', 'Unique value'].forEach(label =>
      headRow.appendChild(element('th', '', label)));
    const body = table.createTBody();
    table.hidden = true;
    results.appendChild(table);

    let matchCount = 0;
    const describe = db => {
      const parts = [db.total == null ? 'Starting…' : db.done + '/' + db.total + ' tables', db.matches + ' matches'];
      if (db.failed.length) parts.push(db.failed.length + ' tables skipped');
      if (db.truncated.length) parts.push('first 50 rows only in ' + db.truncated.length + ' tables');
      if (db.capped) parts.push('stopped at 500 rows');
      if (db.error) parts.push(db.error);
      else if (db.stopped) parts.push('stopped');
      else if (db.finished) parts.push('done');
      db.row.status.textContent = parts.join(' · ');
      db.row.status.title = [
        db.failed.length ? 'Skipped: ' + db.failed.join(', ') : '',
        db.truncated.length ? 'Limited: ' + db.truncated.join(', ') : '',
      ].filter(Boolean).join('\n');
    };

    function handle(event, databases) {
      if (event.type === 'error') throw new Error(event.error);
      const db = databases.get(event.database);
      if (!db) return;
      if (event.type === 'start') {
        db.total = event.total;
        db.row.progress.max = event.total || 1;
        db.row.progress.value = 0;
      } else if (event.type === 'progress') {
        db.done = event.done;
        db.row.progress.value = event.done;
        if (event.failed) db.failed.push(event.failed);
        if (event.truncated) db.truncated.push(event.truncated);
        event.rows.forEach(hit => hit.matches.forEach(match => {
          const tr = body.insertRow();
          tr.insertCell().textContent = event.database;
          const tableCell = tr.insertCell();
          tableCell.textContent = hit.tableName;
          tableCell.title = hit.schemaName + '.' + hit.tableName;
          tr.insertCell().textContent = match.column;
          const link = element('button', 'link text-primary text-left', match.value);
          link.type = 'button';
          link.style.overflowWrap = 'anywhere';
          link.title = 'Open this row';
          link.addEventListener('click', () => openRow(cs, event.database, hit, match.column, match.value));
          tr.insertCell().appendChild(link);
          const keyCell = tr.insertCell();
          keyCell.textContent = !hit.key ? 'Restart the server to see this'
            : hit.key.map(part => part.column + ' = ' + part.value).join(', ');
          keyCell.style.overflowWrap = 'anywhere';
          db.matches++;
          matchCount++;
          table.hidden = false;
        }));
      } else if (event.type === 'done') {
        db.finished = true;
        db.capped = event.capped;
        db.error = event.error;
        if (!db.error && !db.capped) db.row.progress.value = db.row.progress.max = db.total || 1;
      }
      describe(db);
    }

    async function run() {
      const term = input.value;
      const selected = databaseRows.filter(row => row.checkbox.checked);
      if (!term.trim()) { summary.textContent = 'Enter a text to find.'; input.focus(); return; }
      if (!selected.length) { summary.textContent = 'Select at least one database.'; return; }

      const abort = state.abort = new AbortController();
      body.replaceChildren();
      table.hidden = true;
      matchCount = 0;
      const databases = new Map();
      databaseRows.forEach(row => {
        row.progress.hidden = row.status.hidden = !row.checkbox.checked;
        row.checkbox.disabled = true;
      });
      all.disabled = true;
      selected.forEach(row => {
        const db = { row, total: null, done: 0, matches: 0, failed: [], truncated: [] };
        // A progress element without a value shows as "busy" until the total is known.
        row.progress.removeAttribute('value');
        databases.set(row.name, db);
        describe(db);
      });
      setButton(true);
      summary.textContent = 'Searching…';
      let outcome;
      try {
        const response = await fetch('/api/search-values', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ connectionString: cs, databases: selected.map(row => row.name), term }),
          signal: abort.signal,
        });
        if (response.status === 404) throw new Error('Rebuild and restart the server to use value search.');
        if (!response.ok) throw new Error((await response.json()).error);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffered = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          const lines = buffered.split('\n');
          buffered = lines.pop();
          lines.filter(Boolean).forEach(line => handle(JSON.parse(line), databases));
          if (matchCount) summary.textContent = 'Searching… ' + matchCount + ' matches';
        }
        if ([...databases.values()].some(db => !db.finished)) throw new Error('The search ended early.');
        outcome = matchCount ? matchCount + ' matches' : 'No matches found.';
      } catch (err) {
        outcome = abort.signal.aborted ? 'Stopped. ' + matchCount + ' matches'
          : 'Search failed: ' + (err.message || 'Request failed.');
        databases.forEach(db => {
          if (db.finished) return;
          db.stopped = true;
          if (!db.row.progress.hasAttribute('value')) db.row.progress.value = 0;
          describe(db);
        });
      }
      summary.textContent = outcome;
      databaseRows.forEach(row => { row.checkbox.disabled = false; });
      all.disabled = false;
      setButton(false);
    }

    form.addEventListener('submit', e => { e.preventDefault(); run(); });

    const close = element('form', 'modal-backdrop');
    close.method = 'dialog';
    close.appendChild(element('button', '', 'close'));
    const closeButton = element('button', 'btn btn-sm btn-circle btn-ghost', '✕');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', 'Close');
    closeButton.addEventListener('click', () => dialog.close());
    const header = element('div', 'flex items-center justify-between');
    header.append(title, closeButton);

    box.append(header, form, allLabel, list, summary, results);
    dialog.append(box, close);
    document.body.appendChild(dialog);
    setButton(false);
    state.focus = () => input.focus();
    return state;
  }

  window.openValueSearch = function () {
    if (!CS || !databases.length || document.querySelector('dialog[open]')) return;
    // Rebuild when the connection or its database list changed.
    if (search && (search.cs !== CS || search.names.join('\n') !== databases.join('\n'))) {
      if (search.abort) search.abort.abort();
      search.dialog.remove();
      search = null;
    }
    if (!search) search = build(CS, databases.slice());
    search.dialog.showModal();
    search.focus();
  };
})();
