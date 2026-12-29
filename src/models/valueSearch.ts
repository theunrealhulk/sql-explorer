// Shared shapes and limits for "search a value in every column of every table".

export const ROWS_PER_TABLE = 50;
export const ROWS_PER_DATABASE = 500;

export interface ValueMatchRow {
  schemaName: string;
  tableName: string;
  row: Record<string, unknown>;
  matches: { column: string; value: string }[];
  // What tells this row apart from the others of its table.
  key: { column: string; value: string }[];
}

export type ValueSearchEvent =
  | { type: 'start'; database: string; total: number }
  | { type: 'progress'; database: string; done: number; rows: ValueMatchRow[]; failed?: string; truncated?: string }
  | { type: 'done'; database: string; error?: string; capped?: boolean };

export type ValueSearchListener = (event: ValueSearchEvent) => void;

// Binary values are useless as text and can be huge, so only a preview is sent.
export function displayRow(row: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(row)) {
    if (Buffer.isBuffer(value)) {
      row[key] = '0x' + value.subarray(0, 32).toString('hex') + (value.length > 32 ? '…' : '');
    }
  }
  return row;
}

export function preview(value: unknown): string {
  const text = value instanceof Date ? value.toISOString() : String(value);
  return text.length > 300 ? text.slice(0, 300) + '…' : text;
}

// Without a declared key, pick columns until their values differ in every matched row.
export function addRowKeys(rows: ValueMatchRow[], declared: string[]): void {
  if (!rows.length) return;
  let columns = declared;
  if (!columns.length) {
    columns = [];
    const candidates = Object.keys(rows[0].row);
    const distinct = (picked: string[]): number =>
      new Set(rows.map(hit => JSON.stringify(picked.map(column => hit.row[column])))).size;
    let best = 0;
    while (best < rows.length) {
      let next: string | undefined;
      for (const column of candidates) {
        const count = distinct([...columns, column]);
        if (count > best) { best = count; next = column; }
      }
      // Nothing more to gain: the remaining rows are identical.
      if (next === undefined) break;
      columns.push(next);
    }
  }
  for (const hit of rows) {
    hit.key = columns.map(column => ({
      column, value: hit.row[column] == null ? 'NULL' : preview(hit.row[column]),
    }));
  }
}
