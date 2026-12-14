import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { analyze } from './engine';
import { checkViolation } from './hints';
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

const run = (schemaSql: string, migrationSql: string, budget = 64) =>
  analyze({ schemaSql, migrationSql, budget, seed: 42 }, factory);

describe('checkViolation capture groups (regression: hint path was broken)', () => {
  it('length(col) >= n targets the named column', () => {
    const v = checkViolation('length(password) >= 8');
    expect(v?.column).toBe('password');
    expect(String(v?.value).length).toBeLessThan(8);
  });
  it('numeric comparison targets the named column', () => {
    const v = checkViolation('balance >= 0');
    expect(v?.column).toBe('balance');
    expect(v?.value).toBe(-1);
  });
  it('IN list targets the named column without throwing', () => {
    const v = checkViolation("status IN ('open', 'done')");
    expect(v?.column).toBe('status');
    expect(v?.value).toBe('__not_in_list__');
  });
  it("col <> '' targets the named column", () => {
    const v = checkViolation("name <> ''");
    expect(v?.column).toBe('name');
    expect(v?.value).toBe('');
  });
  it('IS NOT NULL targets the named column', () => {
    const v = checkViolation('email IS NOT NULL');
    expect(v?.column).toBe('email');
    expect(v?.value).toBeNull();
  });
});

describe('trial isolation and deferred constraints', () => {
  it('deferred FK violations are rejected, not counted as valid datasets', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL);
       CREATE TABLE orders (id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED, note TEXT);`,
      `CREATE INDEX orders_note_idx ON orders (note);`,
    );
    // Orphan candidates (user_id=888888001) would pass INSERT inside a
    // transaction but must fail the forced IMMEDIATE check.
    expect(r.stats.rejectedBySchema).toBeGreaterThan(0);
    expect(r.outcome).toBe('no-counterexample');
  }, 120_000);

  it('same inputs twice give identical verified fixtures (no sequence drift in claims)', async () => {
    const schema = `CREATE TABLE t (id SERIAL PRIMARY KEY, label TEXT);`;
    const mig = `ALTER TABLE t ADD CONSTRAINT t_id_small CHECK (id < 2);`;
    const a = await run(schema, mig);
    const b = await run(schema, mig);
    expect(a.outcome).toBe('counterexample-found');
    expect(b.outcome).toBe('counterexample-found');
    expect(b.counterexample?.statements).toEqual(a.counterexample?.statements);
  }, 180_000);
});

describe('schema-aware generation regressions', () => {
  it('composite foreign keys pair positionally and produce valid parents', async () => {
    const r = await run(
      `CREATE TABLE parents (a INT NOT NULL, b INT NOT NULL, PRIMARY KEY (a, b));
       CREATE TABLE children (id SERIAL PRIMARY KEY, x INT NOT NULL, y INT NOT NULL,
         FOREIGN KEY (x, y) REFERENCES parents(a, b));`,
      `CREATE INDEX children_x_idx ON children (x);`,
    );
    expect(r.outcome).toBe('no-counterexample');
    expect(r.stats.validDatasets).toBeGreaterThan(0);
  }, 120_000);

  it('quoted mixed-case identifiers are honored', async () => {
    const r = await run(
      `CREATE TABLE "MyUsers" ("Id" INT PRIMARY KEY, "Email" TEXT);`,
      `CREATE UNIQUE INDEX mu_email_lower ON "MyUsers" (LOWER("Email"));`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23505');
  }, 120_000);

  it('VARCHAR(3) columns receive fitting filler values', async () => {
    const r = await run(
      `CREATE TABLE t (id SERIAL PRIMARY KEY, code VARCHAR(3) NOT NULL, name TEXT);`,
      `ALTER TABLE t ALTER COLUMN name SET NOT NULL;`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23502');
  }, 120_000);

  it('GENERATED ALWAYS identity columns are never inserted explicitly', async () => {
    const r = await run(
      `CREATE TABLE t (id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name TEXT);`,
      `ALTER TABLE t ALTER COLUMN name SET NOT NULL;`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.statements.join(' ')).not.toMatch(/INSERT INTO "t" \("id"/);
  }, 120_000);

  it('TRIM() expression uniqueness is discovered', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL);`,
      `CREATE UNIQUE INDEX users_name_trim_idx ON users (TRIM(name));`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23505');
  }, 120_000);

  it('existing CHECK that defeats all filler yields inconclusive, never a guess', async () => {
    const r = await run(
      `CREATE TABLE tasks (id SERIAL PRIMARY KEY, status TEXT NOT NULL CHECK (status IN ('open', 'done')), title TEXT NOT NULL);`,
      `ALTER TABLE tasks ADD CONSTRAINT tasks_status_unique UNIQUE (status);`,
    );
    expect(r.outcome).toBe('inconclusive');
    expect(r.stats.validDatasets).toBe(0);
    expect(r.stats.rejectedBySchema).toBeGreaterThan(0);
  }, 120_000);

  it('multi-statement migration attribution comes from the failing statement error', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, name TEXT, email TEXT NOT NULL);`,
      `ALTER TABLE users ADD COLUMN nickname TEXT;
       ALTER TABLE users ALTER COLUMN name SET NOT NULL;`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23502');
    expect(r.counterexample?.category).toBe('not-null-violation');
  }, 120_000);

  it('stats are internally consistent on a harmless migration', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);`,
      `CREATE INDEX users_email_idx ON users (email);`,
    );
    expect(r.outcome).toBe('no-counterexample');
    expect(r.stats.migrationExecutions).toBe(r.stats.validDatasets);
    expect(r.stats.rejectedBySchema + r.stats.validDatasets).toBeLessThanOrEqual(r.stats.attempted + 1);
    expect(r.stats.generated).toBeGreaterThanOrEqual(r.stats.attempted);
  }, 120_000);

  it('missing input is classified separately from invalid schema', async () => {
    const r = await run('   ', 'CREATE INDEX i ON t (x);');
    expect(r.outcome).toBe('missing-input');
  }, 30_000);

  it('schema-qualified tables in a non-public schema are introspected', async () => {
    const r = await run(
      `CREATE SCHEMA app;
       CREATE TABLE app.users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);`,
      `CREATE UNIQUE INDEX app_users_lower ON app.users (LOWER(email));`,
    );
    expect(r.outcome).toBe('counterexample-found');
  }, 120_000);
});

describe('round-3 classification regressions', () => {
  it('volatile migrations are downgraded to inconclusive even when failures match', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);`,
      `CREATE TABLE probe AS SELECT random() AS r;
       CREATE UNIQUE INDEX users_email_lower_idx ON users (LOWER(email));`,
    );
    expect(r.outcome).toBe('inconclusive');
    expect(r.title).toContain('Volatile');
  }, 180_000);

  it('a sleeping migration surfaces as timeout, not a data failure', async () => {
    // PGlite cannot interrupt pg_sleep via statement_timeout (verified
    // experimentally), so the engine deadline is the binding limit:
    // baseline passes after 20s, the deadline then stops the search.
    const r = await analyze(
      {
        schemaSql: `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL);`,
        migrationSql: `SELECT pg_sleep(20);`,
        budget: 8,
        seed: 42,
        deadlineMs: 30_000,
      },
      factory,
    );
    expect(r.outcome).toBe('timeout');
    expect(r.counterexample).toBeUndefined();
  }, 180_000);

  it('ADD COLUMN NOT NULL attribution uses the failing statement', async () => {
    const r = await run(
      `CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT NOT NULL);`,
      `ALTER TABLE users ADD COLUMN status TEXT NOT NULL;`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.title).toContain('new NOT NULL column');
  }, 180_000);

  it('baseline label reflects actual rows from CREATE TABLE AS', async () => {
    const r = await run(
      `CREATE TABLE seed AS SELECT 1 AS id, 'a@x.com' AS email;
       CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL);
       INSERT INTO users (email) SELECT email FROM seed;`,
      `CREATE UNIQUE INDEX users_email_lower_idx ON users (LOWER(email));`,
    );
    // Baseline already contains data; label must not claim "empty database".
    expect(r.baselineLabel).not.toBe('empty database');
  }, 180_000);
});

describe('adversarial round-3 regressions (WSD A1c/A5/A6)', () => {
  it('A1c: volatile hidden in a schema function is downgraded, never verified', async () => {
    const r = await run(
      `CREATE TABLE t (v TEXT);
       CREATE FUNCTION flaky() RETURNS boolean LANGUAGE sql AS $$ SELECT random() < 0.9 $$;`,
      `DO $$BEGIN IF EXISTS (SELECT 1 FROM t) AND flaky() THEN RAISE EXCEPTION 'boom' USING ERRCODE = '23514'; END IF; END$$;`,
      32,
    );
    expect(r.outcome).not.toBe('counterexample-found');
  }, 180_000);

  it('A5: trigger set_config session coupling is downgraded, never verified-false-cause', async () => {
    const r = await run(
      `CREATE TABLE t (v TEXT);
       CREATE FUNCTION bump() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM set_config('mw.bad', '1', false); RETURN NEW; END$$;
       CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW EXECUTE FUNCTION bump();`,
      `DO $$BEGIN IF current_setting('mw.bad', true) = '1' THEN RAISE EXCEPTION 'flag set' USING ERRCODE = '23514'; END IF; END$$;`,
      32,
    );
    expect(r.outcome).toBe('inconclusive');
    expect(r.title).toContain('Volatile');
  }, 180_000);

  it('A6: ALTER TABLE ONLY hint + literal CHECK violation are discovered', async () => {
    const r = await run(
      `CREATE SCHEMA app;
       CREATE TABLE app.t (id INT PRIMARY KEY, v TEXT);`,
      `ALTER TABLE ONLY app.t ADD CONSTRAINT ck CHECK (v <> 'secret-value');`,
    );
    expect(r.outcome).toBe('counterexample-found');
    expect(r.counterexample?.migrationError.code).toBe('23514');
  }, 180_000);
});
