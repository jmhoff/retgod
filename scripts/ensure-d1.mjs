#!/usr/bin/env node
/**
 * Creates the environment's D1 database if it does not exist yet.
 *
 *   node scripts/ensure-d1.mjs <preview|prod>
 *
 * `wrangler deploy` creates missing KV namespaces and R2 buckets itself (automatic
 * provisioning), but migrations run *before* deploy, so on the very first deploy the
 * database must already exist. D1 is looked up by `database_name`, so no id has to be
 * written back to wrangler.jsonc. Placed in Western Europe (the users are Danish).
 */
import { execFileSync } from 'node:child_process';
import { unstable_readConfig } from 'wrangler';

const env = process.argv[2];
if (env !== 'preview' && env !== 'prod') {
  console.error('Usage: node scripts/ensure-d1.mjs <preview|prod>');
  process.exit(1);
}

const config = unstable_readConfig({ env });
const db = config.d1_databases.find((d) => d.binding === 'DB');
if (!db?.database_name) {
  console.error(`[ensure-d1] No DB binding with a database_name in env "${env}"`);
  process.exit(1);
}

const wrangler = (args) =>
  execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

try {
  wrangler(['d1', 'info', db.database_name, '--env', env, '--json']);
  console.log(`[ensure-d1] ${db.database_name} exists`);
} catch (error) {
  const output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  if (!/couldn't find|not found|7404/i.test(output)) {
    console.error(output);
    process.exit(1);
  }
  console.log(`[ensure-d1] creating ${db.database_name} (weur)`);
  wrangler(['d1', 'create', db.database_name, '--location', 'weur', '--no-update-config']);
}
