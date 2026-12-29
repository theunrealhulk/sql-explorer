import {
  TableInfo,
  ColumnInfo,
  PrimaryKeyColumn,
  ForeignKeyReference,
  ForeignKeyLookup,
  TableData,
  ObjectCategories,
  RoutineCategories,
  DatabaseStat,
} from './SqlServerModel';
import type { ValueSearchListener } from './valueSearch';

// Engine-agnostic data-access contract. Both SqlServerModel and SqliteModel
// implement this shape (as static methods), so controllers and any shared code
// can operate without depending on a specific database engine.
export interface DbProvider {
  listDatabases(connectionString: string): Promise<string[]>;

  listDatabaseStats(connectionString: string): Promise<DatabaseStat[]>;

  listObjects(connectionString: string, database: string): Promise<ObjectCategories>;

  listRoutines(connectionString: string, database: string): Promise<RoutineCategories>;

  searchValues(
    connectionString: string,
    databases: string[],
    term: string,
    onEvent: ValueSearchListener,
    signal: AbortSignal
  ): Promise<void>;

  // Only for engines whose listObjects leaves view row counts out.
  countViewRows?(
    connectionString: string,
    database: string,
    views: { schemaName: string; name: string }[]
  ): Promise<number[]>;

  searchTables(
    connectionString: string,
    term: string
  ): Promise<{ database: string; tables: { name: string; schemaName: string }[] }[]>;

  listTables(
    connectionString: string,
    database: string,
    sort: string,
    dir: string,
    page: number,
    pageSize: number,
    filter: string,
    columnFilters?: Record<string, string>,
    search?: string
  ): Promise<{ tables: TableInfo[]; total: number; page: number; pageSize: number }>;

  listColumns(
    connectionString: string,
    database: string,
    schema: string,
    table: string
  ): Promise<ColumnInfo[]>;

  listPrimaryKeys(connectionString: string, database: string): Promise<PrimaryKeyColumn[]>;

  getForeignKeyReferences(
    connectionString: string, database: string, schema: string, table: string
  ): Promise<ForeignKeyReference[]>;

  queryForeignKeyRows(
    connectionString: string, database: string, lookups: ForeignKeyLookup[], includeRow: boolean
  ): Promise<(Record<string, unknown> | null)[]>;

  findPrimaryKeyMatches(
    connectionString: string,
    database: string,
    keys: PrimaryKeyColumn[],
    value: string | number | boolean
  ): Promise<PrimaryKeyColumn[]>;

  getRowByPrimaryKey(
    connectionString: string,
    database: string,
    schema: string,
    table: string,
    column: string,
    value: string | number | boolean
  ): Promise<Record<string, unknown> | null>;

  getRelations(
    connectionString: string,
    database: string,
    schema: string,
    table: string
  ): Promise<{ references: string[]; referencedBy: string[] }>;

  getForeignKeyOptions(
    connectionString: string,
    database: string,
    schema: string,
    table: string
  ): Promise<{ column: string; refTable: string; refColumn: string; values: unknown[] }[]>;

  getDbRelations(
    connectionString: string,
    database: string
  ): Promise<{
    edges: { from: string; to: string }[];
    isolatedCount: number;
    isolatedTables: string[];
  }>;

  runQuery(
    connectionString: string,
    database: string,
    sqlText: string
  ): Promise<{
    resultSets: { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean }[];
    rowsAffected: number[];
  }>;

  getSchema(connectionString: string, database: string): Promise<Record<string, string[]>>;

  getViewDefinition(
    connectionString: string,
    database: string,
    schema: string,
    view: string
  ): Promise<string>;

  getTableData(
    connectionString: string,
    database: string,
    schema: string,
    table: string,
    page: number,
    pageSize: number,
    search?: string,
    fuzzy?: boolean,
    caseSensitive?: boolean,
    columnFilters?: Record<string, string>,
    sortColumn?: string,
    sortDir?: string
  ): Promise<TableData>;
}
