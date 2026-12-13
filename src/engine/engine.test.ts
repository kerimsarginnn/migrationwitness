import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { analyze } from './engine';
import type { DbAdapter, DbFactory } from './types';

const factory: DbFactory = async () => {
  const db = new PGlite();
  await db.waitReady;
  const adapter: DbAdapter = {
    exec: async (sql) => {
      await db.exec(sql);
    },
    query: async <T,>(sql: string): Promise<T[]> => {
      const res = await db.query(sql);
      return res.rows as unknown as T[];
    },
    close: async () => {
      await db.close();
    },
  };
  return adapter;
};

const run = (schemaSql: string, migrationSql: string, budget = 60) =>
  analyze({ schemaSql, migrationSql, budget, seed: 42 }, factory);

describe('MigrationWitness engine — verified counterexamples', () => {
  it('case-insensitive unique index (critical example)', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);`,
      `CREATE UNIQUE INDEX users_email_lower_idx ON users (LOWER(email));`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.emptyDb.ok).toBe(true);
    expect(r.counterexample?.migrationError.code).toBe('23505');
    // reproduction SQL must itself be executable in order
    expect(r.counterexample?.reproductionSql).toContain('Ali@Example.com');
  }, 60000);

  it('SET NOT NULL with existing NULLs', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, name TEXT, email TEXT NOT NULL);`,
      `ALTER TABLE users ALTER COLUMN name SET NOT NULL;`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23502');
    expect(r.counterexample?.rows[0].values.name).toBeNull();
  }, 60000);

  it('plain UNIQUE with duplicates', async () => {
    const r = await run(
      `CREATE TABLE products (id SERIAL PRIMARY KEY, sku TEXT NOT NULL);`,
      `ALTER TABLE products ADD CONSTRAINT products_sku_key UNIQUE (sku);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23505');
  }, 60000);

  it('composite UNIQUE', async () => {
    const r = await run(
      `CREATE TABLE enrollments (id SERIAL PRIMARY KEY, student_id INT NOT NULL, course_id INT NOT NULL, term TEXT NOT NULL);`,
      `ALTER TABLE enrollments ADD CONSTRAINT enrollments_combo_key UNIQUE (student_id, course_id);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23505');
  }, 60000);

  it('VARCHAR narrowing', async () => {
    const r = await run(
      `CREATE TABLE products (id SERIAL PRIMARY KEY, sku VARCHAR(100) NOT NULL);`,
      `ALTER TABLE products ALTER COLUMN sku TYPE VARCHAR(10);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(String(r.counterexample?.rows[0].values.sku ?? '').length).toBeGreaterThan(10);
  }, 60000);

  it('CHECK constraint (balance >= 0)', async () => {
    const r = await run(
      `CREATE TABLE accounts (id SERIAL PRIMARY KEY, balance INT NOT NULL);`,
      `ALTER TABLE accounts ADD CONSTRAINT accounts_balance_nonneg CHECK (balance >= 0);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23514');
  }, 60000);

  it('CHECK length constraint', async () => {
    const r = await run(
      `CREATE TABLE credentials (id SERIAL PRIMARY KEY, password TEXT NOT NULL);`,
      `ALTER TABLE credentials ADD CONSTRAINT pw_len CHECK (length(password) >= 8);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23514');
  }, 60000);

  it('type conversion TEXT -> INTEGER overflow/non-numeric', async () => {
    const r = await run(
      `CREATE TABLE metrics (id SERIAL PRIMARY KEY, value TEXT NOT NULL);`,
      `ALTER TABLE metrics ALTER COLUMN value TYPE INTEGER USING value::integer;`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('22P02');
  }, 60000);

  it('foreign key orphan', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL);
       CREATE TABLE orders (id SERIAL PRIMARY KEY, user_id INT NOT NULL, total INT NOT NULL);`,
      `ALTER TABLE orders ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES users(id);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23503');
  }, 60000);

  it('ADD COLUMN NOT NULL without DEFAULT fails only with rows', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL);`,
      `ALTER TABLE users ADD COLUMN status TEXT NOT NULL;`,
    );
    expect(r.outcome).toBe('counterexample-found');
  }, 60000);
});

describe('real-world reconstructions (minimal schemas; engine generates the data itself)', () => {
  // Mastodon #14443: lower(username) + COALESCE(lower(domain),'') unique index.
  it('Mastodon-style case-insensitive composite unique index', async () => {
    const r = await run(
      `CREATE TABLE accounts (id SERIAL PRIMARY KEY, username TEXT, domain TEXT);`,
      `CREATE UNIQUE INDEX index_accounts_on_username_and_domain_lower ON accounts (lower(username), COALESCE(lower(domain), ''));`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23505');
  }, 60000);

  // LobeHub #9493: narrowing to varchar(255) over longer existing values.
  it('LobeHub-style varchar(255) narrowing', async () => {
    const r = await run(
      `CREATE TABLE agents (id SERIAL PRIMARY KEY, title TEXT);`,
      `ALTER TABLE agents ALTER COLUMN title SET DATA TYPE varchar(255);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('22001');
    const len = String(r.counterexample?.rows[0].values.title ?? '').length;
    expect(len).toBeGreaterThan(255);
  }, 60000);

  // GitLab #199909: unique index over accumulated duplicate triples.
  it('GitLab-style composite unique index over duplicate triples', async () => {
    const r = await run(
      `CREATE TABLE lfs_objects_projects (id SERIAL PRIMARY KEY, lfs_object_id INT, project_id INT, repository_type TEXT);`,
      `CREATE UNIQUE INDEX index_lfs_objects_projects_unique ON lfs_objects_projects (lfs_object_id, project_id, repository_type);`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23505');
  }, 60000);
});

describe('honest non-counterexample outcomes', () => {
  it('reports no-counterexample (never "safe") for a harmless index', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);`,
      `CREATE INDEX users_email_idx ON users (email);`,
    );
    expect(r.outcome).toBe('no-counterexample');
    expect(r.summary).toContain('NOT proof');
    expect(r.candidatesTested).toBeGreaterThan(0);
  }, 60000);

  it('invalid schema is classified, not crashed', async () => {
    const r = await run(
      `CREATE TABLE broken (id SERIAL PRIMARY KEY, x INT NOT NULL, x INT);`,
      `ALTER TABLE broken ADD COLUMN y TEXT;`,
    );
    expect(r.outcome).toBe('invalid-schema');
    expect(r.schemaError?.message).toBeTruthy();
  }, 60000);

  it('migration failing on empty DB is classified separately', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL);`,
      `ALTER TABLE users ALTER COLUMN missing TYPE INTEGER;`,
    );
    expect(r.outcome).toBe('migration-fails-empty');
    expect(r.emptyDb.ok).toBe(false);
  }, 60000);

  it('same inputs + seed give the same verdict', async () => {
    const schema = `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);`;
    const mig = `CREATE UNIQUE INDEX uidx ON users (LOWER(email));`;
    const a = await run(schema, mig);
    const b = await run(schema, mig);
    expect(a.outcome).toBe(b.outcome);
    expect(a.counterexample?.statements).toEqual(b.counterexample?.statements);
  }, 120000);
});
