import { normalizeIdent, stripComments } from './sql';

/**
 * Targeted migration hints. These only prioritize candidate generation;
 * every claimed counterexample is still verified by executing real
 * PostgreSQL (see engine.ts). Heuristics never invent results.
 */
export type HintKind =
  | 'not-null'
  | 'unique'
  | 'unique-expr'
  | 'composite-unique'
  | 'check'
  | 'type-change'
  | 'varchar-narrow'
  | 'fk'
  | 'add-column-not-null'
  | 'primary-key'
  | 'seed-condition';

export interface MigrationHint {
  kind: HintKind;
  table: string;
  columns: string[];
  /** e.g. LOWER, UPPER, TRIM for expression indexes */
  transform?: string;
  /** raw CHECK expression or new type text */
  detail?: string;
  label: string;
}

function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      cur += ch;
      if (ch === "'") inStr = false;
      continue;
    }
    if (ch === "'") inStr = true;
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function extractParenContent(sql: string, openIdx: number): string {
  let depth = 0;
  let inStr = false;
  for (let i = openIdx; i < sql.length; i++) {
    const ch = sql[i];
    if (inStr) {
      if (ch === "'") inStr = false;
      continue;
    }
    if (ch === "'") inStr = true;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return sql.slice(openIdx + 1, i);
    }
  }
  return sql.slice(openIdx + 1);
}

/** Identifiers used as columns in an expression, minus function names/keywords. */
const NON_COLUMN = new Set([
  'lower', 'upper', 'trim', 'length', 'abs', 'coalesce', 'nullif', 'btrim',
  'ltrim', 'rtrim', 'initcap', 'left', 'right', 'substring', 'now', 'date',
  'and', 'or', 'not', 'in', 'is', 'null', 'like', 'ilike', 'between', 'case',
  'when', 'then', 'else', 'end', 'true', 'false', 'asc', 'desc', 'nulls',
  'first', 'last', 'where',
]);

function columnsInExpr(expr: string): string[] {
  const clean = expr.replace(/'[^']*'/g, "''");
  const ids = clean.match(/"?[a-zA-Z_][a-zA-Z0-9_]*"?/g) ?? [];
  const out: string[] = [];
  for (const raw of ids) {
    const id = normalizeIdent(raw);
    if (!NON_COLUMN.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

// Capture includes surrounding quotes when present, so normalizeIdent
// can preserve case for quoted identifiers (PostgreSQL semantics).
const IDENT = '("[a-zA-Z_][a-zA-Z0-9_]*"|[a-zA-Z_][a-zA-Z0-9_]*)';

export function parseHints(migrationSql: string): MigrationHint[] {
  const sql = stripComments(migrationSql);
  const hints: MigrationHint[] = [];
  const push = (h: MigrationHint) => {
    const key = JSON.stringify(h);
    if (!hints.some((x) => JSON.stringify(x) === key)) hints.push(h);
  };

  // ALTER TABLE t ALTER COLUMN c SET NOT NULL
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}\\s+alter\\s+(?:column\\s+)?${IDENT}\\s+set\\s+not\\s+null`, 'gi'))) {
    const table = normalizeIdent(m[2]);
    const col = normalizeIdent(m[3]);
    push({ kind: 'not-null', table, columns: [col], label: `SET NOT NULL on ${table}.${col}` });
  }

  // CREATE UNIQUE INDEX ... ON t (exprs)
  for (const m of sql.matchAll(/create\s+unique\s+index[^;]*?\bon\s+(?:"?[a-zA-Z_][\w]*"?\.)?("[a-zA-Z_][\w]*"|[a-zA-Z_][\w]*)\s*\(/gi)) {
    const table = normalizeIdent(m[1]);
    const openIdx = sql.indexOf('(', m.index ?? 0);
    const inside = extractParenContent(sql, openIdx);
    const exprs = splitTopLevel(inside);
    const cols: string[] = [];
    let transform: string | undefined;
    for (const e of exprs) {
      const tm = e.match(/\b(lower|upper|trim|btrim|initcap)\s*\(/i);
      if (tm) transform = tm[1].toUpperCase();
      for (const c of columnsInExpr(e)) if (!cols.includes(c)) cols.push(c);
    }
    if (cols.length === 0) continue;
    push({
      kind: cols.length > 1 ? 'composite-unique' : transform ? 'unique-expr' : 'unique',
      table,
      columns: cols,
      transform,
      label: `UNIQUE index on ${table}(${cols.join(', ')})${transform ? ` via ${transform}()` : ''}`,
    });
  }

  // ADD CONSTRAINT ... UNIQUE (cols) / ADD UNIQUE (cols) / ADD PRIMARY KEY (cols)
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}[^;]*?\\badd\\s+(?:constraint\\s+${IDENT}\\s+)?(unique|primary\\s+key)\\s*\\(`, 'gi'))) {
    const table = normalizeIdent(m[2]);
    const what = m[4].toLowerCase();
    const openIdx = sql.indexOf('(', m.index ?? 0);
    const inside = extractParenContent(sql, openIdx);
    const cols = splitTopLevel(inside).map((e) => normalizeIdent(e)).filter(Boolean);
    if (!cols.length) continue;
    push({
      kind: what.includes('primary') ? 'primary-key' : cols.length > 1 ? 'composite-unique' : 'unique',
      table,
      columns: cols,
      label: `${what.includes('primary') ? 'PRIMARY KEY' : 'UNIQUE'} on ${table}(${cols.join(', ')})`,
    });
  }

  // ADD CONSTRAINT ... CHECK (expr)  and ADD CHECK (expr)
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}[^;]*?\\badd\\s+(?:constraint\\s+${IDENT}\\s+)?check\\s*\\(`, 'gi'))) {
    const table = normalizeIdent(m[2]);
    const openIdx = sql.indexOf('(', m.index ?? 0);
    const expr = extractParenContent(sql, openIdx);
    push({
      kind: 'check',
      table,
      columns: columnsInExpr(expr),
      detail: expr.trim(),
      label: `CHECK on ${table}: ${expr.trim()}`,
    });
  }

  // ALTER TABLE t ADD CONSTRAINT ... FOREIGN KEY (c) REFERENCES rt (rc)
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}[^;]*?foreign\\s+key\\s*\\(([^)]+)\\)\\s*references\\s+(?:${IDENT}\\.)?${IDENT}`, 'gi'))) {
    const table = normalizeIdent(m[2]);
    const cols = m[3].split(',').map((c) => normalizeIdent(c)).filter(Boolean);
    const refTable = normalizeIdent(m[5]);
    push({ kind: 'fk', table, columns: cols, detail: refTable, label: `FOREIGN KEY ${table}(${cols.join(', ')}) → ${refTable}` });
  }

  // ALTER TABLE t ALTER COLUMN c TYPE <newtype>
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}\\s+alter\\s+(?:column\\s+)?${IDENT}\\s+(?:set\\s+data\\s+)?type\\s+([a-zA-Z]+(?:\\s*\\(\\s*[\\d\\s,]+\\s*\\))?)`, 'gi'))) {
    const table = normalizeIdent(m[2]);
    const col = normalizeIdent(m[3]);
    const newType = m[4].trim();
    const vn = newType.match(/^varchar\s*\(\s*(\d+)\s*\)/i) ?? newType.match(/^character\s+varying\s*\(\s*(\d+)\s*\)/i) ?? newType.match(/^char\s*\(\s*(\d+)\s*\)/i);
    push({
      kind: vn ? 'varchar-narrow' : 'type-change',
      table,
      columns: [col],
      detail: newType,
      label: `TYPE change on ${table}.${col} → ${newType}`,
    });
  }

  // ALTER TABLE t ADD COLUMN c <type> NOT NULL  (no DEFAULT)
  for (const m of sql.matchAll(new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:${IDENT}\\.)?${IDENT}\\s+add\\s+(?:column\\s+)?${IDENT}\\s+[^;]*?\\bnot\\s+null\\b[^;]*`, 'gi'))) {
    const stmt = m[0];
    if (/\bdefault\b/i.test(stmt)) continue;
    const table = normalizeIdent(m[2]);
    const col = normalizeIdent(m[3]);
    push({
      kind: 'add-column-not-null',
      table,
      columns: [col],
      label: `ADD COLUMN ${table}.${col} NOT NULL without DEFAULT`,
    });
  }

  // INSERT INTO dest (...) SELECT ... FROM src WHERE col = 'lit' AND ...
  // Data migrations copy only rows matching the WHERE clause; seed
  // candidates must satisfy those literal conditions to be copied at all.
  for (const m of sql.matchAll(/insert\s+into\s+(?:"?[a-zA-Z_][\w]*"?\.)?"?[a-zA-Z_][\w]*"?\s*\([^)]*\)\s*select\b[^;]*?\bfrom\s+(?:"?[a-zA-Z_][\w]*"?\.)?("[a-zA-Z_][\w]*"|[a-zA-Z_][\w]*)\s+where\s+([^;]+)/gi)) {
    const table = normalizeIdent(m[1]);
    const conditions: { column: string; value: string | number }[] = [];
    for (const part of m[2].split(/\s+and\s+/i)) {
      const cm = part.trim().match(new RegExp(`^(?:\\w+\\.)?${IDENT}\\s*=\\s*('(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?)$`, 'i'));
      if (!cm) continue;
      const raw = cm[2];
      const value = raw.startsWith("'") ? raw.slice(1, -1).replace(/''/g, "'") : Number(raw);
      conditions.push({ column: normalizeIdent(cm[1]), value });
    }
    if (conditions.length === 0) continue;
    push({
      kind: 'seed-condition',
      table,
      columns: conditions.map((c) => c.column),
      detail: JSON.stringify(conditions),
      label: `Seed rows in ${table} matching WHERE (${conditions.map((c) => `${c.column} = ${JSON.stringify(c.value)}`).join(' AND ')})`,
    });
  }

  return hints;
}

/** Parse a simple CHECK expression into a violating candidate value, if understood. */
export function checkViolation(expr: string | undefined): { column: string; value: string | number | null; note: string } | undefined {
  if (!expr) return undefined;
  const e = expr.trim();
  // length(col) >= n  -> short string ; length(col) <= n -> long string
  // NOTE: IDENT has exactly one capture group; indices below are col=1, op=2, n=3.
  let m = e.match(new RegExp(`length\\s*\\(\\s*${IDENT}\\s*\\)\\s*(>=|>|<=|<)\\s*(\\d+)`, 'i'));
  if (m) {
    const col = normalizeIdent(m[1]);
    const op = m[2];
    const n = parseInt(m[3], 10);
    if (op === '>=' || op === '>') {
      const len = Math.min(100_000, Math.max(0, op === '>=' ? n - 1 : n));
      return { column: col, value: 'x'.repeat(len), note: `length(${col}) must be ${op} ${n}` };
    }
    return { column: col, value: 'x'.repeat(Math.min(100_000, n + 1)), note: `length(${col}) must be ${op} ${n}` };
  }
  // col > n, col >= n, col < n, col <= n, col = n, col <> n (numeric)
  m = e.match(new RegExp(`^${IDENT}\\s*(>=|<=|<>|!=|>|<|=)\\s*(-?\\d+(?:\\.\\d+)?)$`, 'i')) ??
    e.match(new RegExp(`${IDENT}\\s*(>=|<=|<>|!=|>|<|=)\\s*(-?\\d+(?:\\.\\d+)?)`, 'i'));
  if (m) {
    const col = normalizeIdent(m[1]);
    const op = m[2];
    const n = parseFloat(m[3]);
    const value = op === '>' || op === '>=' ? (op === '>' ? n : n - 1) : op === '<' || op === '<=' ? (op === '<' ? n : n + 1) : op === '=' ? n + 1 : n;
    return { column: col, value, note: `${col} ${op} ${n}` };
  }
  // col <> '' / col != ''
  m = e.match(new RegExp(`${IDENT}\\s*(?:<>|!=)\\s*''`, 'i'));
  if (m) return { column: normalizeIdent(m[1]), value: '', note: `${normalizeIdent(m[1])} must not be empty` };
  // col <> 'literal' / col != 'literal' -> the literal itself violates
  m = e.match(new RegExp(`${IDENT}\\s*(?:<>|!=)\\s*'((?:[^']|'')*)'`, 'i'));
  if (m) {
    return { column: normalizeIdent(m[1]), value: m[2].replace(/''/g, "'"), note: `${normalizeIdent(m[1])} must differ from the literal` };
  }
  // col IN (...)
  m = e.match(new RegExp(`${IDENT}\\s+in\\s*\\(([^)]+)\\)`, 'i'));
  if (m) {
    const col = normalizeIdent(m[1]);
    const list = m[2];
    if (/'/.test(list)) return { column: col, value: '__not_in_list__', note: `${col} must be one of the listed values` };
    const nums = list.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    return { column: col, value: nums.length ? Math.max(...nums) + 1 : 999999, note: `${col} must be one of the listed values` };
  }
  // col IS NOT NULL
  m = e.match(new RegExp(`${IDENT}\\s+is\\s+not\\s+null`, 'i'));
  if (m) return { column: normalizeIdent(m[1]), value: null, note: `${normalizeIdent(m[1])} must not be NULL` };
  // simple comparisons flipped: n < col
  m = e.match(new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s*(>=|<=|<>|!=|>|<|=)\\s*${IDENT}`, 'i'));
  if (m) {
    const n = parseFloat(m[1]);
    const op = m[2];
    const col = normalizeIdent(m[3]);
    const value = op === '<' ? n : op === '<=' ? n - 1 : op === '>' ? n : op === '>=' ? n + 1 : n;
    return { column: col, value, note: `${n} ${op} ${col}` };
  }
  return undefined;
}

export function needsFreshDatabase(migrationSql: string): boolean {
  const sql = stripComments(migrationSql);
  return (
    /\bconcurrently\b/i.test(sql) ||
    /\bstart\s+transaction\b/i.test(sql) ||
    // Transaction-ending/control statements at statement boundaries
    // (BEGIN, COMMIT, END, ROLLBACK, ABORT) break rollback-trial isolation.
    /(^|;)\s*(begin|commit|end|rollback|abort)\b/i.test(sql) ||
    // SAVEPOINT / SET LOCAL only have meaning inside a transaction block;
    // statement-by-statement replay would change their semantics.
    /\bsavepoint\b/i.test(sql) ||
    /\bset\s+(local|session)\b/i.test(sql)
  );
}
