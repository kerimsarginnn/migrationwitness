import { insertStatement, mulberry32, quoteIdent, type SqlValue } from './sql';
import { checkViolation, type MigrationHint } from './hints';
import type { DbAdapter } from './types';

export interface ColumnMeta {
  name: string;
  dataType: string; // information_schema data_type
  udtName: string;
  charMaxLen: number | null;
  numPrecision: number | null;
  numScale: number | null;
  nullable: boolean;
  hasDefault: boolean;
  defaultExpr: string | null;
  isIdentity: boolean;
  isGenerated: boolean;
}

export interface TableMeta {
  name: string;
  columns: ColumnMeta[];
}

export interface FkMeta {
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
}

export interface SchemaMeta {
  tables: TableMeta[];
  fks: FkMeta[];
  enumValues: Record<string, string[]>;
}

export async function introspect(db: DbAdapter): Promise<SchemaMeta> {
  const tables: TableMeta[] = [];
  const tableRows = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name`,
  );
  const colRows = await db.query<Record<string, unknown>>(
    `SELECT table_name, column_name, data_type, udt_name,
            character_maximum_length, numeric_precision, numeric_scale,
            is_nullable, column_default, is_identity, is_generated
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`,
  );
  const byTable = new Map<string, TableMeta>();
  for (const t of tableRows) {
    const tm: TableMeta = { name: t.table_name, columns: [] };
    byTable.set(t.table_name, tm);
    tables.push(tm);
  }
  for (const r of colRows) {
    const tm = byTable.get(String(r.table_name));
    if (!tm) continue;
    const def = r.column_default ? String(r.column_default) : null;
    tm.columns.push({
      name: String(r.column_name),
      dataType: String(r.data_type),
      udtName: String(r.udt_name),
      charMaxLen: r.character_maximum_length === null ? null : Number(r.character_maximum_length),
      numPrecision: r.numeric_precision === null ? null : Number(r.numeric_precision),
      numScale: r.numeric_scale === null ? null : Number(r.numeric_scale),
      nullable: String(r.is_nullable) === 'YES',
      hasDefault: def !== null,
      defaultExpr: def,
      isIdentity: String(r.is_identity ?? 'NO') === 'YES',
      isGenerated: String(r.is_generated ?? 'NEVER') === 'ALWAYS',
    });
  }

  const fkRows = await db.query<Record<string, unknown>>(
    `SELECT cl.relname AS table_name, a.attname AS column_name,
            cf.relname AS ref_table, af.attname AS ref_column
     FROM pg_constraint con
     JOIN pg_class cl ON cl.oid = con.conrelid
     JOIN pg_class cf ON cf.oid = con.confrelid
     JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = ANY (con.conkey)
     JOIN pg_attribute af ON af.attrelid = cf.oid AND af.attnum = ANY (con.confkey)
     WHERE con.contype = 'f' AND cl.relnamespace = 'public'::regnamespace`,
  ).catch(() => [] as Record<string, unknown>[]);

  const fks: FkMeta[] = fkRows.map((r) => ({
    table: String(r.table_name),
    column: String(r.column_name),
    refTable: String(r.ref_table),
    refColumn: String(r.ref_column),
  }));

  const enumValues: Record<string, string[]> = {};
  const enumRows = await db.query<{ udt_name: string; enum_label: string }>(
    `SELECT t.typname AS udt_name, e.enumlabel AS enum_label
     FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
     ORDER BY t.typname, e.enumsortorder`,
  ).catch(() => [] as { udt_name: string; enum_label: string }[]);
  for (const r of enumRows) {
    (enumValues[r.udt_name] ??= []).push(r.enum_label);
  }

  return { tables, fks, enumValues };
}

export interface CandidateRow {
  table: string;
  values: Record<string, SqlValue>;
}

export interface Candidate {
  kind: MigrationHint['kind'] | 'generic';
  label: string;
  rows: CandidateRow[];
  statements: string[];
}

const TEXT_TYPES = new Set(['text', 'character varying', 'character', 'char', 'varchar']);
const INT_TYPES = new Set(['integer', 'bigint', 'smallint', 'serial', 'bigserial', 'smallserial']);

export class CandidateGenerator {
  private rng: () => number;
  private counter = 0;
  private meta: SchemaMeta;

  constructor(
    meta: SchemaMeta,
    seed: number,
  ) {
    this.meta = meta;
    this.rng = mulberry32(seed);
  }

  private table(name: string): TableMeta | undefined {
    return this.meta.tables.find((t) => t.name === name);
  }

  private filler(col: ColumnMeta, n: number): SqlValue {
    const name = col.name.toLowerCase();
    if (this.meta.enumValues[col.udtName]?.length) return this.meta.enumValues[col.udtName][0];
    if (TEXT_TYPES.has(col.dataType) || TEXT_TYPES.has(col.udtName)) {
      if (name.includes('email')) return `user${n}@example.com`;
      if (name.includes('url')) return `https://example.com/${n}`;
      if (col.udtName === 'uuid' || name === 'id' || name.endsWith('_uuid')) return this.uuid(n);
      return `valid-value-${n}`;
    }
    if (col.udtName === 'uuid') return this.uuid(n);
    if (INT_TYPES.has(col.dataType) || INT_TYPES.has(col.udtName)) return 100 + n;
    if (col.dataType === 'numeric' || col.udtName === 'numeric' || col.dataType === 'decimal') return 42.5;
    if (col.dataType === 'double precision' || col.dataType === 'real') return 42.5;
    if (col.dataType === 'boolean') return true;
    if (col.dataType === 'date') return '2024-06-15';
    if (col.dataType.includes('timestamp') || col.dataType.includes('time')) return '2024-06-15T12:00:00Z';
    if (col.dataType === 'json' || col.dataType === 'jsonb' || col.udtName === 'jsonb' || col.udtName === 'json') return '{}';
    if (col.dataType === 'bytea') return '\\x00';
    if (col.dataType === 'ARRAY') return '{}';
    return `valid-value-${n}`;
  }

  private uuid(n: number): string {
    return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  }

  /** Columns we may set explicitly; generated columns are never settable. */
  private settableCols(table: TableMeta): ColumnMeta[] {
    return table.columns.filter((c) => !c.isGenerated);
  }

  private isAutoValue(col: ColumnMeta): boolean {
    // serial (nextval default) / identity columns: omit so PG assigns a
    // value. This also keeps fixtures readable — no fabricated ids.
    return (
      col.isIdentity ||
      /serial/i.test(col.udtName) ||
      (col.defaultExpr !== null && /nextval\s*\(/i.test(col.defaultExpr))
    );
  }

  /** Baseline valid row for a table; optionally override specific columns. */
  baseline(tableName: string, counter: number, overrides: Record<string, SqlValue> = {}): CandidateRow {
    const table = this.table(tableName);
    if (!table) return { table: tableName, values: overrides };
    const values: Record<string, SqlValue> = {};
    for (const col of this.settableCols(table)) {
      if (this.isAutoValue(col) && !(col.name in overrides)) continue;
      if (col.name in overrides) values[col.name] = overrides[col.name];
      else values[col.name] = this.filler(col, counter);
    }
    return { table: tableName, values };
  }

  /** Parent rows needed so baseline rows satisfy ORIGINAL foreign keys. */
  private parentsFor(row: CandidateRow, depth: number, seen: Set<string>): CandidateRow[] {
    if (depth > 2) return [];
    const out: CandidateRow[] = [];
    for (const fk of this.meta.fks.filter((f) => f.table === row.table)) {
      const v = row.values[fk.column];
      if (v === undefined || v === null) continue;
      const key = `${fk.refTable}.${fk.refColumn}=${String(v)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const parent = this.baseline(fk.refTable, Number(v) || this.counter + 1, { [fk.refColumn]: v });
      out.push(...this.parentsFor(parent, depth + 1, seen), parent);
    }
    return out;
  }

  private make(kind: Candidate['kind'], label: string, rows: CandidateRow[]): Candidate {
    // Dedupe identical parent+row combos while preserving order.
    return {
      kind,
      label,
      rows,
      statements: rows.map((r) => insertStatement(r.table, r.values)),
    };
  }

  private withParents(row: CandidateRow): CandidateRow[] {
    return [...this.parentsFor(row, 0, new Set()), row];
  }

  private withParentsMulti(rows: CandidateRow[]): CandidateRow[] {
    const seen = new Set<string>();
    const out: CandidateRow[] = [];
    for (const r of rows) {
      for (const p of this.parentsFor(r, 0, seen)) out.push(p);
      out.push(r);
    }
    return out;
  }

  generate(hints: MigrationHint[]): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    const add = (c: Candidate) => {
      const key = c.statements.join('\n');
      if (seen.has(key)) return;
      seen.add(key);
      out.push(c);
    };

    const targetedTables = [...new Set(hints.map((h) => h.table))];
    const tablesToProbe = targetedTables.length
      ? targetedTables
      : this.meta.tables.map((t) => t.name);

    // ---- Hint-directed candidates (tried first) ----
    for (const hint of hints) {
      const table = this.table(hint.table);
      if (!table) continue;
      this.counter++;

      if (hint.kind === 'not-null') {
        for (const col of hint.columns) {
          const row = this.baseline(hint.table, this.counter, { [col]: null });
          add(this.make('not-null', hint.label, this.withParents(row)));
        }
      }

      if (hint.kind === 'unique' || hint.kind === 'primary-key' || hint.kind === 'composite-unique') {
        const overrides: Record<string, SqlValue> = {};
        for (const c of hint.columns) {
          const colMeta = table.columns.find((c2) => c2.name === c);
          if (colMeta) overrides[c] = this.filler(colMeta, 7);
        }
        const r1 = this.baseline(hint.table, 7, overrides);
        const r2 = this.baseline(hint.table, 8, overrides); // differs elsewhere, same unique combo
        add(this.make(hint.kind, hint.label, this.withParentsMulti([r1, r2])));
        const d1 = this.baseline(hint.table, 7, overrides);
        const d2 = this.baseline(hint.table, 7, overrides);
        add(this.make(hint.kind, hint.label + ' (exact duplicates)', this.withParentsMulti([d1, d2])));
      }

      if (hint.kind === 'unique-expr') {
        const col = hint.columns[0];
        const colMeta = table.columns.find((c) => c.name === col);
        if (colMeta) {
          const base = this.filler(colMeta, 3);
          const variants: SqlValue[] =
            hint.transform === 'UPPER'
              ? [String(base).toLowerCase(), String(base).toUpperCase()]
              : hint.transform === 'TRIM' || hint.transform === 'BTRIM'
                ? [`  ${base}  `.trim() === String(base) ? ` ${base}` : base, `${base} `]
                : [String(base).toUpperCase(), String(base).toLowerCase()];
          // email-flavoured deterministic pair when column looks like email
          const pair: [SqlValue, SqlValue] = col.toLowerCase().includes('email')
            ? ['Ali@Example.com', 'ali@example.com']
            : [variants[0], variants[1]];
          if (pair[0] !== pair[1]) {
            const r1 = this.baseline(hint.table, 21, { [col]: pair[0] });
            const r2 = this.baseline(hint.table, 22, { [col]: pair[1] });
            add(this.make('unique-expr', hint.label, this.withParentsMulti([r1, r2])));
          }
          // also exact duplicates under the expression
          const e1 = this.baseline(hint.table, 23, { [col]: base });
          const e2 = this.baseline(hint.table, 24, { [col]: base });
          add(this.make('unique-expr', hint.label + ' (exact duplicates)', this.withParentsMulti([e1, e2])));
        }
      }

      if (hint.kind === 'check') {
        const v = checkViolation(hint.detail);
        if (v) {
          const row = this.baseline(hint.table, this.counter, { [v.column]: v.value });
          add(this.make('check', hint.label, this.withParents(row)));
        }
        // Generic boundary rows for the checked columns often find the rest.
        for (const colName of hint.columns) {
          const colMeta = table.columns.find((c) => c.name === colName);
          if (!colMeta) continue;
          const pool = this.boundaryPool(colMeta);
          for (const val of pool) {
            const row = this.baseline(hint.table, this.counter, { [colName]: val });
            add(this.make('check', hint.label, this.withParents(row)));
          }
        }
      }

      if (hint.kind === 'varchar-narrow') {
        const col = hint.columns[0];
        const m = hint.detail?.match(/(\d+)/);
        const n = m ? parseInt(m[1], 10) : 10;
        const row = this.baseline(hint.table, this.counter, { [col]: 'x'.repeat(n + 1) });
        add(this.make('varchar-narrow', hint.label, this.withParents(row)));
        const row2 = this.baseline(hint.table, this.counter, { [col]: 'x'.repeat(Math.max(n * 4, n + 50)) });
        add(this.make('varchar-narrow', hint.label, this.withParents(row2)));
      }

      if (hint.kind === 'type-change') {
        const col = hint.columns[0];
        const colMeta = table.columns.find((c) => c.name === col);
        const t = (hint.detail ?? '').toLowerCase();
        const values: SqlValue[] = [];
        if (/int|serial/.test(t)) values.push('not-a-number', '999999999999', '2147483648', '1.5');
        else if (/numeric|decimal/.test(t)) {
          const mm = t.match(/\(\s*(\d+)\s*,\s*(\d+)\s*\)/);
          if (mm) {
            const p = parseInt(mm[1], 10);
            const s = parseInt(mm[2], 10);
            values.push('9'.repeat(Math.max(1, p - s + 1)) + '.' + '9'.repeat(s + 2), '12345678901234567890.123456789');
          } else values.push('not-a-number', '999999999999999999999999999999');
        } else if (/date|timestamp/.test(t)) values.push('not-a-date', '9999-99-99');
        else if (/bool/.test(t)) values.push('maybe');
        else if (/varchar|char|text/.test(t)) values.push('x'.repeat(5000));
        if (!values.length && colMeta) values.push(...this.boundaryPool(colMeta));
        for (const val of values) {
          const row = this.baseline(hint.table, this.counter, { [col]: val });
          add(this.make('type-change', hint.label, this.withParents(row)));
        }
      }

      if (hint.kind === 'fk') {
        const refTable = hint.detail ?? '';
        const orphans: SqlValue[] = [999999001, 999999002];
        for (const col of hint.columns) {
          for (const val of orphans) {
            // Deliberately NO parent rows: orphan reference.
            const row = this.baseline(hint.table, this.counter, { [col]: val });
            add(this.make('fk', hint.label, [row]));
          }
          void refTable;
        }
      }

      if (hint.kind === 'add-column-not-null') {
        const row = this.baseline(hint.table, this.counter);
        add(this.make('add-column-not-null', hint.label, this.withParents(row)));
      }
    }

    // ---- Generic boundary candidates for every probed table ----
    for (const tableName of tablesToProbe) {
      const table = this.table(tableName);
      if (!table) continue;
      this.counter++;

      // Any existing row (catches ADD COLUMN NOT NULL, several type changes).
      const anyRow = this.baseline(tableName, this.counter);
      add(this.make('generic', `Existing row in ${tableName}`, this.withParents(anyRow)));

      // Exact duplicate pair (plain UNIQUE / PK additions).
      const d1 = this.baseline(tableName, 31);
      const d2 = this.baseline(tableName, 31);
      add(this.make('generic', `Duplicate rows in ${tableName}`, this.withParentsMulti([d1, d2])));

      // NULL in each nullable column.
      for (const col of table.columns) {
        if (!col.nullable || this.isAutoValue(col)) continue;
        const row = this.baseline(tableName, this.counter, { [col.name]: null });
        add(this.make('generic', `NULL in ${tableName}.${col.name}`, this.withParents(row)));
      }

      // Boundary pool per column.
      for (const col of table.columns) {
        if (this.isAutoValue(col)) continue;
        const pool = this.boundaryPool(col);
        for (const val of pool.slice(0, 4)) {
          const row = this.baseline(tableName, this.counter, { [col.name]: val });
          add(this.make('generic', `Boundary value for ${tableName}.${col.name}`, this.withParents(row)));
        }
      }

      // Case-variant pairs for text columns (expression unique indexes missed by hints).
      for (const col of table.columns) {
        if (!TEXT_TYPES.has(col.dataType) && !TEXT_TYPES.has(col.udtName)) continue;
        const base = col.name.toLowerCase().includes('email') ? 'Ali@Example.com' : 'Valid-Value-41';
        const alt = col.name.toLowerCase().includes('email') ? 'ali@example.com' : 'valid-value-41';
        const r1 = this.baseline(tableName, 41, { [col.name]: base });
        const r2 = this.baseline(tableName, 42, { [col.name]: alt });
        add(this.make('generic', `Case-variant pair in ${tableName}.${col.name}`, this.withParentsMulti([r1, r2])));
        // Whitespace-variant pair (TRIM expression indexes).
        const w1 = this.baseline(tableName, 43, { [col.name]: ` ${String(base)}` });
        const w2 = this.baseline(tableName, 44, { [col.name]: `${String(base)} ` });
        void w1; void w2;
      }

      // Orphan rows for ORIGINAL fk columns whose parents are absent (in case
      // the migration adds/changes FK enforcement semantics).
      for (const fk of this.meta.fks.filter((f) => f.table === tableName)) {
        const row = this.baseline(tableName, this.counter, { [fk.column]: 888888001 });
        add(this.make('generic', `Orphan reference in ${tableName}.${fk.column}`, [row]));
      }

      // Seeded randomized rows.
      for (let i = 0; i < 3; i++) {
        const row = this.baseline(tableName, 1000 + Math.floor(this.rng() * 100000));
        add(this.make('generic', `Seeded random row in ${tableName}`, this.withParents(row)));
      }
    }

    return out;
  }

  private boundaryPool(col: ColumnMeta): SqlValue[] {
    if (TEXT_TYPES.has(col.dataType) || TEXT_TYPES.has(col.udtName)) {
      const pool: SqlValue[] = ['', ' ', 'x'.repeat(300), 'not-a-number'];
      if (col.charMaxLen) pool.unshift('x'.repeat(col.charMaxLen + 1));
      return pool;
    }
    if (INT_TYPES.has(col.dataType) || INT_TYPES.has(col.udtName)) {
      return [-1, 0, 2147483647, 2147483648, 9999999999];
    }
    if (col.dataType === 'numeric' || col.dataType === 'double precision' || col.dataType === 'real') {
      return [0, -1, 999999999999, 1.23456789012325];
    }
    if (col.dataType === 'boolean') return [false];
    if (col.dataType === 'date') return ['0001-01-01', '9999-12-31'];
    return [];
  }

  /** Human labels for hint kinds, used in explanations. */
  static describe(kind: Candidate['kind'], label: string): string {
    const intro: Record<string, string> = {
      'not-null': 'Existing rows can hold NULL in this column today, but the migration requires NOT NULL. The generated row is valid under the current schema and is rejected only after the migration runs.',
      unique: 'The current schema allows duplicate values, but the migration makes them unique. The generated duplicates are valid today and collide under the new constraint.',
      'unique-expr': 'The current schema treats these values as distinct, but the new expression index normalizes them (e.g. case or whitespace) and then sees a collision.',
      'composite-unique': 'Each value is fine on its own today, but the combination repeats — and the new composite unique constraint forbids exactly that combination.',
      'primary-key': 'The current schema allows these values to repeat, but the new PRIMARY KEY requires every combination to be unique and non-NULL.',
      check: 'The current schema accepts this value, but the new CHECK constraint rejects it. The row below violates the proposed check while satisfying every existing constraint.',
      'varchar-narrow': 'The current column is wide enough for this value, but the narrowed length truncates/rejects it.',
      'type-change': 'The value is valid for the current column type, but cannot be converted to the proposed type.',
      fk: 'This row references a parent that does not exist. The current schema allows it (no FK yet), but the new foreign key rejects it.',
      'add-column-not-null': 'The migration adds a NOT NULL column without a DEFAULT. Any existing row makes that fail — it only succeeds on an empty table.',
      generic: 'This record is valid under the current schema, but the migration fails when it exists. Note which column the PostgreSQL error points at.',
    };
    return `${intro[kind] ?? intro.generic}\n\nHint: ${label}`;
  }
}

export { quoteIdent };
