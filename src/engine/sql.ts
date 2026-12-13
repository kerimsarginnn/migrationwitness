/** SQL literal rendering + small deterministic RNG. */

export type SqlValue = string | number | boolean | null;

export function sqlLiteral(v: SqlValue): string {
  if (v === null) return 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  return `'${v.replace(/'/g, "''")}'`;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Mulberry32 — tiny deterministic PRNG so analysis is reproducible per seed. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function insertStatement(table: string, values: Record<string, SqlValue>): string {
  const cols = Object.keys(values);
  const colList = cols.map(quoteIdent).join(', ');
  const valList = cols.map((c) => sqlLiteral(values[c])).join(', ');
  // Support schema-qualified names ("app.users") without splitting a
  // single quoted identifier that itself contains a dot.
  const qualified = table
    .split('.')
    .map((part) => quoteIdent(part.replace(/^"|"$/g, '').replace(/""/g, '"')))
    .join('.');
  return `INSERT INTO ${qualified} (${colList}) VALUES (${valList});`;
}

/**
 * Strip -- line comments and block comments for heuristic parsing,
 * respecting single-quoted strings and dollar-quoted strings so that
 * comment markers inside literals survive.
 */
export function stripComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'") {
      // String literal: copy verbatim, handling '' escapes.
      out += ch;
      i++;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            out += sql[i + 1];
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end !== -1) {
          out += sql.slice(i, end + tag.length);
          i = end + tag.length;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Normalize a captured identifier the way PostgreSQL would interpret it:
 * double-quoted identifiers keep their case; unquoted ones fold to lower.
 */
export function normalizeIdent(raw: string): string {
  const t = raw.trim();
  if (t.startsWith('"')) {
    return t.replace(/^"/, '').replace(/"$/, '').replace(/""/g, '"');
  }
  return t.toLowerCase();
}

/**
 * Split a SQL script into statements on top-level semicolons, respecting
 * single-quoted strings, dollar-quoted strings, and comments. Used so
 * fresh-database verification replays a script the same way running the
 * exported reproduction file statement-by-statement would.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') { cur += sql[i]; i++; }
      continue;
    }
    if (ch === '/' && next === '*') {
      cur += '/*';
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) { cur += sql[i]; i++; }
      if (i < sql.length) { cur += '*/'; i += 2; }
      continue;
    }
    if (ch === "'") {
      cur += ch;
      i++;
      while (i < sql.length) {
        cur += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { cur += sql[i + 1]; i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '$') {
      const m = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        if (end !== -1) {
          cur += sql.slice(i, end + tag.length);
          i = end + tag.length;
          continue;
        }
      }
    }
    if (ch === ';') {
      const stmt = cur.trim();
      if (stmt) out.push(stmt);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
    i++;
  }
  const tail = cur.trim();
  if (tail) out.push(tail);
  return out;
}
