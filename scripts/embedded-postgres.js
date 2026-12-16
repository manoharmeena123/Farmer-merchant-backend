/**
 * Starts a local PostgreSQL server using embedded-postgres (no Docker or system
 * PostgreSQL installation required). Data is persisted in <backend>/.pgdata.
 *
 * Usage:
 *   npm run db:embedded
 *
 * The server listens on localhost:5433 with user/password postgres/postgres and
 * creates the "farmer_merchant" database on first run. Press Ctrl+C to stop.
 */
const path = require('path');
const fs = require('fs');

async function main() {
  // embedded-postgres is an ES module, load it dynamically from CommonJS.
  const { default: EmbeddedPostgres } = await import('embedded-postgres');

  const dataDir = path.resolve(__dirname, '..', '.pgdata');
  const alreadyInitialised = fs.existsSync(path.join(dataDir, 'PG_VERSION'));

  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port: 5433,
    persistent: true,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    autoRehydrateSymlinks: true,
    onLog: (message) => process.stdout.write(`[postgres] ${message}\n`),
    onError: (message) => process.stderr.write(`[postgres] ${message}\n`),
  });

  if (!alreadyInitialised) {
    console.log('Initialising embedded PostgreSQL cluster in .pgdata ...');
    await pg.initialise();
  }

  await pg.start();

  try {
    await pg.createDatabase('farmer_merchant');
    console.log('Created database "farmer_merchant".');
  } catch (err) {
    // Database already exists on subsequent runs.
    const msg = err instanceof Error ? err.message : String(err);
    if (!/already exists/i.test(msg)) {
      console.warn(`createDatabase warning: ${msg}`);
    }
  }

  console.log('Embedded PostgreSQL is running on postgresql://postgres:postgres@localhost:5433/farmer_merchant');
  console.log('Keep this terminal open. Press Ctrl+C to stop the database.');

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await pg.stop();
    } catch (err) {
      console.error('Error while stopping embedded PostgreSQL:', err);
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown);

  // Keep the process alive until interrupted.
  await new Promise(() => {});
}

main().catch((err) => {
  console.error('Failed to start embedded PostgreSQL:', err);
  process.exit(1);
});
