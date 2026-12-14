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
  schema: string;
  columns: ColumnMeta[];
}

/** Qualified display name used in INSERTs and rows ("app.users" outside public). */
export function qualifiedName(t: TableMeta): string {
  return t.schema && t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name;
}

export interface FkMeta {
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
}

/** A (possibly composite) foreign key with positional column pairing. */
export interface FkGroup {
  table: string;
  refTable: string;
  pairs: { column: string; refColumn: string }[];
}

export interface SchemaMeta {
  tables: TableMeta[];
  fks: FkMeta[];
  fkGroups: FkGroup[];
  enumValues: Record<string, string[]>;
  /** "table.column" keys for GENERATED ALWAYS identity columns. */
  identityAlways: string[];
}

const SYSTEM_SCHEMAS = new Set(['pg_catalog', 'information_schema', 'pg_toast']);

export async function introspect(db: DbAdapter): Promise<SchemaMeta> {
  const tables: TableMeta[] = [];
  const tableRows = await db.query<{ table_name: string; table_schema: string }>(
    `SELECT table_name, table_schema FROM information_schema.tables
     WHERE table_type = 'BASE TABLE'
       AND table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
     ORDER BY table_schema, table_name`,
  );
  const colRows = await db.query<Record<string, unknown>>(
    `SELECT table_name, table_schema, column_name, data_type, udt_name,
            character_maximum_length, numeric_precision, numeric_scale,
            is_nullable, column_default, is_identity, is_generated
     FROM information_schema.columns
     WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
     ORDER BY table_schema, table_name, ordinal_position`,
  );
  const byTable = new Map<string, TableMeta>();
  for (const t of tableRows) {
    if (SYSTEM_SCHEMAS.has(t.table_schema)) continue;
    const tm: TableMeta = { name: t.table_name, schema: t.table_schema, columns: [] };
    byTable.set(`${t.table_schema}\u0000${t.table_name}`, tm);
    tables.push(tm);
  }
  for (const r of colRows) {
    const tm = byTable.get(`${String(r.table_schema)}\u0000${String(r.table_name)}`);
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

  // Positional pairing via unnest(...) WITH ORDINALITY: conkey[i] pairs
  // with confkey[i]. The previous ANY()×ANY() cross-join fabricated
  // incorrect pairs for composite foreign keys.
  const qual = (schema: string, name: string) =>
    schema && schema !== 'public' ? `${schema}.${name}` : name;
  const fkRows = await db.query<Record<string, unknown>>(
    `SELECT con.oid AS con_oid, ns.nspname AS table_schema, cl.relname AS table_name,
            a.attname AS column_name, rns.nspname AS ref_schema,
            cf.relname AS ref_table, af.attname AS ref_column
     FROM pg_constraint con
     JOIN pg_class cl ON cl.oid = con.conrelid
     JOIN pg_namespace ns ON ns.oid = cl.relnamespace
     JOIN pg_class cf ON cf.oid = con.confrelid
     JOIN pg_namespace rns ON rns.oid = cf.relnamespace
     JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS u(fk_attnum, ref_attnum, ord) ON true
     JOIN pg_attribute a ON a.attrelid = cl.oid AND a.attnum = u.fk_attnum
     JOIN pg_attribute af ON af.attrelid = cf.oid AND af.attnum = u.ref_attnum
     WHERE con.contype = 'f'
       AND ns.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
     ORDER BY con.oid, u.ord`,
  ).catch(() => [] as Record<string, unknown>[]);

  const fks: FkMeta[] = [];
  const fkGroups: FkGroup[] = [];
  const groupByOid = new Map<string, FkGroup>();
  for (const r of fkRows) {
    const table = qual(String(r.table_schema), String(r.table_name));
    const refTable = qual(String(r.ref_schema), String(r.ref_table));
    const pair = { column: String(r.column_name), refColumn: String(r.ref_column) };
    fks.push({ table, ...pair, refTable });
    const key = String(r.con_oid);
    let g = groupByOid.get(key);
    if (!g) {
      g = { table, refTable, pairs: [] };
      groupByOid.set(key, g);
      fkGroups.push(g);
    }
    g.pairs.push(pair);
  }

  const identityAlways: string[] = [];
  const iaRows = await db.query<{ table_schema: string; table_name: string; column_name: string }>(
    `SELECT ns.nspname AS table_schema, cl.relname AS table_name, a.attname AS column_name
     FROM pg_attribute a
     JOIN pg_class cl ON cl.oid = a.attrelid
     JOIN pg_namespace ns ON ns.oid = cl.relnamespace
     WHERE a.attidentity = 'a' AND cl.relkind IN ('r', 'p')`,
  ).catch(() => [] as { table_schema: string; table_name: string; column_name: string }[]);
  for (const r of iaRows) {
    identityAlways.push(`${qual(r.table_schema, r.table_name)}\u0000${r.column_name}`);
  }

  const enumValues: Record<string, string[]> = {};
  const enumRows = await db.query<{ udt_name: string; enum_label: string }>(
    `SELECT t.typname AS udt_name, e.enumlabel AS enum_label
     FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
     ORDER BY t.typname, e.enumsortorder`,
  ).catch(() => [] as { udt_name: string; enum_label: string }[]);
  for (const r of enumRows) {
    (enumValues[r.udt_name] ??= []).push(r.enum_label);
  }

  return { tables, fks, fkGroups, enumValues, identityAlways };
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
    // Exact (possibly qualified), then bare-name fallback for hints that
    // captured only the table part of a schema-qualified reference.
    return (
      this.meta.tables.find((t) => qualifiedName(t) === name) ??
      this.meta.tables.find((t) => t.name === name) ??
      this.meta.tables.find((t) => t.name === name.split('.').pop())
    );
  }

  private fitText(s: string, col: ColumnMeta): string {
    if (col.charMaxLen !== null && s.length > col.charMaxLen) return s.slice(0, col.charMaxLen);
    return s;
  }

  private filler(col: ColumnMeta, n: number): SqlValue {
    const name = col.name.toLowerCase();
    if (this.meta.enumValues[col.udtName]?.length) return this.meta.enumValues[col.udtName][0];
    if (TEXT_TYPES.has(col.dataType) || TEXT_TYPES.has(col.udtName)) {
      if (col.udtName === 'uuid' || name === 'id' || name.endsWith('_uuid')) return this.uuid(n);
      if (name.includes('email')) return this.fitText(`user${n}@example.com`, col);
      if (name.includes('url')) return this.fitText(`https://example.com/${n}`, col);
      return this.fitText(`valid-value-${n}`, col);
    }
    if (col.udtName === 'uuid') return this.uuid(n);
    if (INT_TYPES.has(col.dataType) || INT_TYPES.has(col.udtName)) {
      if (col.udtName === 'int2' || col.dataType === 'smallint') return 100 + (n % 30000);
      return 100 + n;
    }
    if (col.dataType === 'numeric' || col.udtName === 'numeric' || col.dataType === 'decimal') {
      if (col.numPrecision !== null) {
        const scale = col.numScale ?? 0;
        const intDigits = Math.max(1, col.numPrecision - scale);
        const v = Number(`${'9'.repeat(Math.min(intDigits, 4))}${scale > 0 ? '.5' : ''}`);
        return Number.isFinite(v) ? v : 42.5;
      }
      return 42.5;
    }
    if (col.dataType === 'double precision' || col.dataType === 'real') return 42.5;
    if (col.dataType === 'boolean') return true;
    if (col.dataType === 'date') return '2024-06-15';
    if (col.dataType.includes('timestamp') || col.dataType.includes('time')) return '2024-06-15T12:00:00Z';
    if (col.dataType === 'json' || col.dataType === 'jsonb' || col.udtName === 'jsonb' || col.udtName === 'json') return '{}';
    if (col.dataType === 'bytea') return '\\x00';
    if (col.dataType === 'ARRAY') return '{}';
    return this.fitText(`valid-value-${n}`, col);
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

  private isIdentityAlways(table: TableMeta, col: ColumnMeta): boolean {
    return this.meta.identityAlways.includes(`${qualifiedName(table)}\u0000${col.name}`);
  }

  private hasLiteralDefault(col: ColumnMeta): boolean {
    if (!col.defaultExpr) return false;
    const d = col.defaultExpr.trim();
    return (
      /^'([^']|'')*'(::[\w ]+)?$/.test(d) ||
      /^-?\d+(\.\d+)?(::[\w ]+)?$/.test(d) ||
      /^(true|false|null)(::[\w ]+)?$/i.test(d)
    );
  }

  /** Baseline valid row for a table; optionally override specific columns. */
  baseline(tableName: string, counter: number, overrides: Record<string, SqlValue> = {}): CandidateRow {
    const table = this.table(tableName);
    if (!table) return { table: tableName, values: overrides };
    const qname = qualifiedName(table);
    const values: Record<string, SqlValue> = {};
    for (const col of this.settableCols(table)) {
      // GENERATED ALWAYS identity rejects explicit values (428C9) — never set it.
      if (this.isIdentityAlways(table, col)) continue;
      if (col.name in overrides) {
        values[col.name] = overrides[col.name];
        continue;
      }
      if (this.isAutoValue(col)) continue;
      // Prefer the column's own literal default over invented filler:
      // omitting the column lets PostgreSQL apply it.
      if (this.hasLiteralDefault(col)) continue;
      values[col.name] = this.filler(col, counter);
    }
    return { table: qname, values };
  }

  /** Parent rows needed so baseline rows satisfy ORIGINAL foreign keys (grouped, positional). */
  private parentsFor(row: CandidateRow, depth: number, seen: Set<string>): CandidateRow[] {
    if (depth > 2) return [];
    const out: CandidateRow[] = [];
    for (const g of this.meta.fkGroups) {
      if (g.table !== row.table) continue;
      const present = g.pairs.filter((p) => row.values[p.column] !== undefined && row.values[p.column] !== null);
      if (present.length === 0) continue;
      const key = `${g.refTable}(${g.pairs.map((p) => `${p.refColumn}=${String(row.values[p.column])}`).join(',')})`;
      if (seen.has(key)) continue;
      seen.add(key);
      const overrides: Record<string, SqlValue> = {};
      let counterSeed = this.counter + 1;
      for (const p of present) {
        overrides[p.refColumn] = row.values[p.column];
        const numeric = Number(row.values[p.column]);
        if (Number.isFinite(numeric)) counterSeed = numeric;
      }
      const parent = this.baseline(g.refTable, counterSeed, overrides);
      out.push(...this.parentsFor(parent, depth + 1, seen), parent);
    }
    // Self-referencing tables: the row itself may be its own parent —
    // the depth/seen guards above keep this bounded; remaining cases are
    // rejected by constraint checks and counted honestly.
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

  generate(hints: MigrationHint[], budget = 48): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    const add = (c: Candidate) => {
      const key = c.statements.join('\n');
      if (seen.has(key)) return;
      seen.add(key);
      out.push(c);
    };

    const targetedTables = [...new Set(hints.map((h) => h.table))];
    // Targeted tables first, but always probe the remaining tables too:
    // migrations often touch more tables than the regex hints capture.
    const allQualified = this.meta.tables.map((t) => qualifiedName(t));
    const tablesToProbe = [...targetedTables, ...allQualified.filter((q) => !targetedTables.includes(q))];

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
        // Bound generated length: an enormous declared length must not
        // allocate an enormous string (hard cap 100k chars).
        const n = Math.min(m ? parseInt(m[1], 10) : 10, 100_000);
        const row = this.baseline(hint.table, this.counter, { [col]: 'x'.repeat(n + 1) });
        add(this.make('varchar-narrow', hint.label, this.withParents(row)));
        const row2 = this.baseline(hint.table, this.counter, { [col]: 'x'.repeat(Math.min(100_000, Math.max(n * 4, n + 50))) });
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

      if (hint.kind === 'seed-condition') {
        let conditions: { column: string; value: string | number }[] = [];
        try {
          conditions = JSON.parse(hint.detail ?? '[]') as { column: string; value: string | number }[];
        } catch {
          conditions = [];
        }
        const baseOverrides: Record<string, SqlValue> = {};
        for (const c of conditions) baseOverrides[c.column] = c.value;
        const textCols = table.columns.filter(
          (c) => (TEXT_TYPES.has(c.dataType) || TEXT_TYPES.has(c.udtName)) && !(c.name in baseOverrides),
        );
        // Conditions satisfied + every other text column long: catches
        // narrowing/overflow in the destination of INSERT ... SELECT.
        const allLong: Record<string, SqlValue> = { ...baseOverrides };
        for (const c of textCols) allLong[c.name] = 'x'.repeat(300);
        const rAll = this.baseline(hint.table, this.counter, allLong);
        add(this.make('seed-condition', hint.label, this.withParents(rAll)));
        for (const c of textCols) {
          const r = this.baseline(hint.table, this.counter, { ...baseOverrides, [c.name]: 'x'.repeat(300) });
          add(this.make('seed-condition', hint.label, this.withParents(r)));
        }
        // Conditions alone (valid copied row) for other data-migration failures.
        const rPlain = this.baseline(hint.table, this.counter, baseOverrides);
        add(this.make('seed-condition', hint.label, this.withParents(rPlain)));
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
        add(this.make('generic', `Whitespace-variant pair in ${tableName}.${col.name}`, this.withParentsMulti([w1, w2])));
      }

      // Orphan rows for ORIGINAL fk columns whose parents are absent (in case
      // the migration adds/changes FK enforcement semantics).
      for (const fk of this.meta.fks.filter((f) => f.table === tableName)) {
        const row = this.baseline(tableName, this.counter, { [fk.column]: 888888001 });
        add(this.make('generic', `Orphan reference in ${tableName}.${fk.column}`, [row]));
      }

      // Seeded randomized rows — count genuinely scales with budget, and
      // rows are mutated (occasional NULL / empty string) for diversity
      // while staying deterministic for a given seed.
      const randomCount = 3 + Math.min(12, Math.floor(budget / 8));
      for (let i = 0; i < randomCount; i++) {
        const row = this.baseline(tableName, 1000 + Math.floor(this.rng() * 100000));
        const roll = this.rng();
        if (roll < 0.2) {
          const nullable = table.columns.filter((c) => c.nullable && !this.isAutoValue(c));
          if (nullable.length) {
            const c = nullable[Math.floor(this.rng() * nullable.length)];
            row.values[c.name] = null;
          }
        } else if (roll < 0.35) {
          const texts = table.columns.filter(
            (c) => TEXT_TYPES.has(c.dataType) || TEXT_TYPES.has(c.udtName),
          );
          if (texts.length) {
            const c = texts[Math.floor(this.rng() * texts.length)];
            row.values[c.name] = '';
          }
        }
        add(this.make('generic', `Seeded random row in ${tableName}`, this.withParents(row)));
      }
    }

    // Hard cap so generation stays bounded on very large schemas; hint-
    // directed candidates were added first and survive truncation.
    return out.length > 500 ? out.slice(0, 500) : out;
  }

  private boundaryPool(col: ColumnMeta): SqlValue[] {
    if (TEXT_TYPES.has(col.dataType) || TEXT_TYPES.has(col.udtName)) {
      const pool: SqlValue[] = ['', ' ', 'x'.repeat(300), 'not-a-number', 'héllo-wörld-✓'];
      if (col.charMaxLen) pool.unshift('x'.repeat(Math.min(100_000, col.charMaxLen + 1)));
      return pool;
    }
    if (INT_TYPES.has(col.dataType) || INT_TYPES.has(col.udtName)) {
      if (col.udtName === 'int2' || col.dataType === 'smallint') return [-1, 0, 32767, 32768];
      return [-1, 0, 2147483647, 2147483648, 9999999999];
    }
    if (col.dataType === 'numeric' || col.dataType === 'double precision' || col.dataType === 'real') {
      return [0, -1, 999999999999, 1.23456789012325];
    }
    if (col.dataType === 'boolean') return [false];
    if (col.dataType === 'date') return ['0001-01-01', '9999-12-31'];
    return [];
  }

}

export { quoteIdent };
