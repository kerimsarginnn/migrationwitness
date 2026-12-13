export interface Example {
  id: string;
  name: string;
  category: string;
  teaches: string;
  schema: string;
  migration: string;
  /** Only for verified real-world reconstructions. */
  sourceUrl?: string;
  sourceLabel?: string;
  realWorld?: boolean;
}

export const EXAMPLES: Example[] = [
  {
    id: 'lower-unique',
    name: 'Case-insensitive email',
    category: 'Unique expression index',
    teaches:
      'The old schema allows Ali@example.com and ali@example.com side by side. Watch what a LOWER() unique index does to them.',
    schema: `CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL
);`,
    migration: `CREATE UNIQUE INDEX users_email_lower_idx
ON users (LOWER(email));`,
  },
  {
    id: 'mastodon',
    name: 'Mastodon accounts',
    category: 'Real-world reconstruction',
    teaches:
      'Reconstructed from Mastodon issue #14443: a lowercase unique index over username+domain collided with accounts that already existed.',
    schema: `CREATE TABLE accounts (
    id SERIAL PRIMARY KEY,
    username TEXT,
    domain TEXT
);`,
    migration: `CREATE UNIQUE INDEX index_accounts_on_username_and_domain_lower
ON accounts (lower(username), COALESCE(lower(domain), ''));`,
    sourceUrl: 'https://github.com/mastodon/mastodon/issues/14443',
    sourceLabel: 'mastodon/mastodon#14443',
    realWorld: true,
  },
  {
    id: 'not-null',
    name: 'SET NOT NULL',
    category: 'Not-null constraint',
    teaches:
      'display_name is optional today, so real rows hold NULL. Then someone tightens the column — the migration now has to scan every row.',
    schema: `CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL,
    display_name TEXT
);`,
    migration: `ALTER TABLE users
ALTER COLUMN display_name SET NOT NULL;`,
  },
  {
    id: 'composite-unique',
    name: 'Composite unique key',
    category: 'Composite uniqueness',
    teaches:
      'Each id is harmless alone. The pair (student_id, course_id) is not — and duplicates of the pair can already be in the table.',
    schema: `CREATE TABLE enrollments (
    id SERIAL PRIMARY KEY,
    student_id INT NOT NULL,
    course_id INT NOT NULL,
    term TEXT NOT NULL
);`,
    migration: `ALTER TABLE enrollments
ADD CONSTRAINT enrollments_student_course_key
UNIQUE (student_id, course_id);`,
  },
  {
    id: 'gitlab-lfs',
    name: 'GitLab LFS objects',
    category: 'Real-world reconstruction',
    teaches:
      'Reconstructed from GitLab issue #199909: uniqueness was enforced in the model but never in the database, so duplicate triples accumulated before the unique index.',
    schema: `CREATE TABLE lfs_objects_projects (
    id SERIAL PRIMARY KEY,
    lfs_object_id INT,
    project_id INT,
    repository_type TEXT
);`,
    migration: `CREATE UNIQUE INDEX index_lfs_objects_projects_unique
ON lfs_objects_projects (lfs_object_id, project_id, repository_type);`,
    sourceUrl: 'https://gitlab.com/gitlab-org/gitlab/-/issues/199909',
    sourceLabel: 'gitlab#199909',
    realWorld: true,
  },
  {
    id: 'varchar-narrow',
    name: 'VARCHAR narrowing',
    category: 'Length narrowing',
    teaches:
      'VARCHAR(100) quietly accepted long SKUs for years. Narrowing to VARCHAR(10) is where every one of them comes back.',
    schema: `CREATE TABLE products (
    id SERIAL PRIMARY KEY,
    sku VARCHAR(100) NOT NULL
);`,
    migration: `ALTER TABLE products
ALTER COLUMN sku TYPE VARCHAR(10);`,
  },
  {
    id: 'lobehub-varchar',
    name: 'LobeHub agent titles',
    category: 'Real-world reconstruction',
    teaches:
      'Reconstructed from LobeHub issue #9493: narrowing a text column to varchar(255) failed on installs that already held longer titles.',
    schema: `CREATE TABLE agents (
    id SERIAL PRIMARY KEY,
    title TEXT
);`,
    migration: `ALTER TABLE agents
ALTER COLUMN title SET DATA TYPE varchar(255);`,
    sourceUrl: 'https://github.com/lobehub/lobehub/issues/9493',
    sourceLabel: 'lobehub#9493',
    realWorld: true,
  },
  {
    id: 'check-balance',
    name: 'CHECK constraint',
    category: 'Check constraint',
    teaches:
      'Nothing stopped a negative balance from being written. A sensible CHECK(balance >= 0) turns yesterday\u2019s data into today\u2019s deployment failure.',
    schema: `CREATE TABLE accounts (
    id SERIAL PRIMARY KEY,
    balance INT NOT NULL
);`,
    migration: `ALTER TABLE accounts
ADD CONSTRAINT accounts_balance_nonneg
CHECK (balance >= 0);`,
  },
  {
    id: 'type-convert',
    name: 'TEXT → INTEGER',
    category: 'Type conversion',
    teaches:
      'The column stored whatever arrived as text. Converting the type means every stored string now has to parse as a number.',
    schema: `CREATE TABLE metrics (
    id SERIAL PRIMARY KEY,
    value TEXT NOT NULL
);`,
    migration: `ALTER TABLE metrics
ALTER COLUMN value TYPE INTEGER
USING value::integer;`,
  },
  {
    id: 'fk-orphan',
    name: 'Foreign key',
    category: 'Foreign key',
    teaches:
      'orders.user_id was never enforced, so orphan references are valid data today. Adding the FK is the moment they become a problem.',
    schema: `CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL
);

CREATE TABLE orders (
    id SERIAL PRIMARY KEY,
    user_id INT NOT NULL,
    total INT NOT NULL
);`,
    migration: `ALTER TABLE orders
ADD CONSTRAINT orders_user_fk
FOREIGN KEY (user_id) REFERENCES users(id);`,
  },
  {
    id: 'add-column',
    name: 'ADD COLUMN … NOT NULL',
    category: 'New column without default',
    teaches:
      'On an empty table this migration is instant. With one existing row it fails, because the new column has no value for that row.',
    schema: `CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email TEXT NOT NULL
);`,
    migration: `ALTER TABLE users
ADD COLUMN status TEXT NOT NULL;`,
  },
  {
    id: 'safe-index',
    name: 'Harmless index (control)',
    category: 'No counterexample expected',
    teaches:
      'A control case: a plain non-unique index cannot be broken by data. MigrationWitness should report \u201cno counterexample found\u201d — never \u201csafe\u201d.',
    schema: `CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL
);`,
    migration: `CREATE INDEX users_email_idx
ON users (email);`,
  },
];
