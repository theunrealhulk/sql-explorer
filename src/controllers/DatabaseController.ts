import { Request, Response } from 'express';
import { getModel } from '../models/DbModel';
import { ForeignKeyLookup } from '../models/SqlServerModel';

export class DatabaseController {
  static async connect(req: Request, res: Response): Promise<void> {
    try {
      const databases = await getModel(req.body.connectionString).listDatabases(req.body.connectionString);
      res.json({ ok: true, databases });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async dbStats(req: Request, res: Response): Promise<void> {
    try {
      const stats = await getModel(req.body.connectionString).listDatabaseStats(req.body.connectionString);
      res.json({ ok: true, stats });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async objects(req: Request, res: Response): Promise<void> {
    const { connectionString, database } = req.body;
    try {
      const categories = await getModel(connectionString).listObjects(connectionString, database);
      res.json({ ok: true, categories });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async viewRowCounts(req: Request, res: Response): Promise<void> {
    const { connectionString, database, views } = req.body;
    try {
      const model = getModel(connectionString);
      if (!model.countViewRows || !Array.isArray(views) || !views.every(view =>
        view && typeof view.schemaName === 'string' && typeof view.name === 'string')) {
        throw new Error('Invalid view row-count request.');
      }
      const counts = await model.countViewRows(connectionString, database, views);
      res.json({ ok: true, counts });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  // Streams one JSON event per line so the UI can show progress per database.
  static async searchValues(req: Request, res: Response): Promise<void> {
    const { connectionString, databases, term } = req.body;
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      if (!Array.isArray(databases) || !databases.length || typeof term !== 'string' ||
          !term.trim() || term.length > 200) {
        throw new Error('Enter a search text (up to 200 characters) and select a database.');
      }
      const model = getModel(connectionString);
      const existing = new Set(await model.listDatabases(connectionString));
      const selected = [...new Set<string>(databases)].filter(name => existing.has(name));
      if (!selected.length) throw new Error('None of the selected databases exist.');
      res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
      await model.searchValues(connectionString, selected, term,
        event => { if (!abort.signal.aborted) res.write(JSON.stringify(event) + '\n'); }, abort.signal);
      res.end();
    } catch (err) {
      if (!res.headersSent) res.status(400).json({ ok: false, error: (err as Error).message });
      else res.end(JSON.stringify({ type: 'error', error: (err as Error).message }) + '\n');
    }
  }

  static async routines(req: Request, res: Response): Promise<void> {
    const { connectionString, database } = req.body;
    try {
      const categories = await getModel(connectionString).listRoutines(connectionString, database);
      res.json({ ok: true, categories });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async tables(req: Request, res: Response): Promise<void> {
    const { connectionString, database, sort, dir, page, pageSize, filter, columnFilters, search } = req.body;
    try {
      const result = await getModel(connectionString).listTables(
        connectionString,
        database,
        sort || 'name',
        dir || 'ASC',
        page || 1,
        pageSize || 25,
        filter || '',
        columnFilters || {},
        search || ''
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async searchTables(req: Request, res: Response): Promise<void> {
    const { connectionString, term } = req.body;
    try {
      const results = await getModel(connectionString).searchTables(connectionString, term || '');
      res.json({ ok: true, results });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async columns(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table } = req.body;
    try {
      const columns = await getModel(connectionString).listColumns(connectionString, database, schema, table);
      res.json({ ok: true, columns });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async primaryKeys(req: Request, res: Response): Promise<void> {
    const { connectionString, database } = req.body;
    try {
      const keys = await getModel(connectionString).listPrimaryKeys(connectionString, database);
      res.json({ ok: true, keys });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async foreignKeyReferences(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table } = req.body;
    try {
      const references = await getModel(connectionString).getForeignKeyReferences(connectionString, database, schema, table);
      res.json({ ok: true, references });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async foreignKeyLookup(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table, matches, includeRow } = req.body;
    try {
      if (typeof schema !== 'string' || typeof table !== 'string' || !Array.isArray(matches) ||
          (includeRow !== true && includeRow !== false) || (includeRow && matches.length !== 1)) {
        throw new Error('Invalid foreign-key lookup.');
      }
      const model = getModel(connectionString);
      const references = await model.getForeignKeyReferences(connectionString, database, schema, table);
      const lookups: ForeignKeyLookup[] = matches.map(match => {
        if (!match || typeof match.id !== 'string' || !Array.isArray(match.values)) {
          throw new Error('Invalid foreign-key lookup.');
        }
        const reference = references.find(item => item.id === match.id);
        if (!reference || match.values.length !== reference.columns.length || !reference.columns.length ||
            !match.values.every((value: unknown) =>
              ['string', 'number', 'boolean'].includes(typeof value) &&
              (typeof value !== 'number' || Number.isFinite(value)))) {
          throw new Error('Invalid foreign-key lookup.');
        }
        return { reference, values: match.values };
      });
      const rows = await model.queryForeignKeyRows(connectionString, database, lookups, includeRow);
      const found = lookups.flatMap((lookup, index) => rows[index] ? [{
        ...lookup.reference, kind: 'foreign', values: lookup.values,
      }] : []);
      res.json({ ok: true, matches: found, ...(includeRow ? { row: rows[0] } : {}) });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async matchingPrimaryKeys(req: Request, res: Response): Promise<void> {
    const { connectionString, database, matches, value } = req.body;
    try {
      if (!Array.isArray(matches) || !['string', 'number', 'boolean'].includes(typeof value) ||
          (typeof value === 'number' && !Number.isFinite(value))) {
        throw new Error('Invalid primary-key lookup.');
      }
      const requested = new Set<string>();
      for (const match of matches) {
        if (!match || typeof match.schemaName !== 'string' || typeof match.tableName !== 'string' ||
            typeof match.columnName !== 'string') throw new Error('Invalid primary-key lookup.');
        requested.add(JSON.stringify([match.schemaName, match.tableName, match.columnName]));
      }
      const model = getModel(connectionString);
      const keys = (await model.listPrimaryKeys(connectionString, database)).filter(key =>
        key.keyCount === 1 && requested.has(JSON.stringify([key.schemaName, key.tableName, key.columnName])));
      if (keys.length !== requested.size) throw new Error('A selected column is not a single-column primary key.');
      const found = await model.findPrimaryKeyMatches(connectionString, database, keys, value);
      res.json({ ok: true, matches: found });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async primaryKeyRow(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table, column, value } = req.body;
    try {
      if (typeof schema !== 'string' || typeof table !== 'string' || typeof column !== 'string' ||
          !['string', 'number', 'boolean'].includes(typeof value) ||
          (typeof value === 'number' && !Number.isFinite(value))) {
        throw new Error('Invalid primary-key lookup.');
      }
      const model = getModel(connectionString);
      const keys = await model.listPrimaryKeys(connectionString, database);
      const valid = keys.some(key => key.schemaName === schema && key.tableName === table &&
        key.columnName === column && key.keyCount === 1);
      if (!valid) throw new Error('The selected column is not a single-column primary key.');
      const row = await model.getRowByPrimaryKey(connectionString, database, schema, table, column, value);
      res.json({ ok: true, row });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async data(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table, page, pageSize, search, fuzzy, caseSensitive, columnFilters, sortColumn, sortDir } = req.body;
    try {
      const result = await getModel(connectionString).getTableData(
        connectionString,
        database,
        schema,
        table,
        page || 1,
        pageSize || 50,
        search || '',
        !!fuzzy,
        !!caseSensitive,
        columnFilters || {},
        sortColumn || '',
        sortDir || ''
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async relations(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table } = req.body;
    try {
      const result = await getModel(connectionString).getRelations(connectionString, database, schema, table);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async dbRelations(req: Request, res: Response): Promise<void> {
    const { connectionString, database } = req.body;
    try {
      const result = await getModel(connectionString).getDbRelations(connectionString, database);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async viewDefinition(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, view } = req.body;
    try {
      const definition = await getModel(connectionString).getViewDefinition(connectionString, database, schema, view);
      res.json({ ok: true, definition });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async schema(req: Request, res: Response): Promise<void> {
    const { connectionString, database } = req.body;
    try {
      const schema = await getModel(connectionString).getSchema(connectionString, database);
      res.json({ ok: true, schema });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async query(req: Request, res: Response): Promise<void> {
    const { connectionString, database, sql } = req.body;
    try {
      const result = await getModel(connectionString).runQuery(connectionString, database, sql || '');
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static async editMeta(req: Request, res: Response): Promise<void> {
    const { connectionString, database, schema, table } = req.body;
    try {
      const model = getModel(connectionString);
      const [columns, fkOptions] = await Promise.all([
        model.listColumns(connectionString, database, schema, table),
        model.getForeignKeyOptions(connectionString, database, schema, table),
      ]);
      res.json({ ok: true, columns, fkOptions });
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  }

  static config(_req: Request, res: Response): void {
    res.json({ connectionString: process.env.DEFAULT_CONNECTION_STRING || '' });
  }

  // Receives an uploaded SQLite file (via multer) and returns a connection
  // string pointing at the stored copy on the server.
  static uploadSqlite(req: Request, res: Response): void {
    const file = (req as Request & { file?: { path: string } }).file;
    if (!file) {
      res.status(400).json({ ok: false, error: 'No file uploaded' });
      return;
    }
    res.json({ ok: true, connectionString: `Data Source=${file.path};` });
  }

}
