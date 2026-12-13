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
  return `INSERT INTO ${quoteIdent(table)} (${colList}) VALUES (${valList});`;
}

/** Strip line comments and block comments for heuristic parsing. */
export function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--.*$/gm, ' ');
}

export function normalizeIdent(raw: string): string {
  return raw.trim().replace(/^"+|"+$/g, '').toLowerCase();
}
