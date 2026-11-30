#!/usr/bin/env node
/**
 * Makes sure the environment's D1 database and KV namespace exist before migrations and deploy.
 *
 *   node scripts/ensure-resources.mjs <preview|prod>
 *
 * - D1 is found by `database_name`, so it only has to exist (migrations run before deploy, so on
 *   the very first deploy it must be created here). Placed in Western Europe.
 * - KV has no name in wrangler.jsonc, so `wrangler deploy` cannot find an existing namespace and
 *   tries to create it again ("a namespace with this account ID and title already exists"). Frosti
 *   solves this with fixed ids in the config; here the namespace is looked up by title
 *   (`<worker name>-sessions`, the title wrangler's own provisioning uses), created if missing, and
 *   its id written into wrangler.jsonc for this deploy. Nothing to copy by hand.
 * R2 buckets are found by name, so `wrangler deploy` handles them itself.
 */
import { execFileSync } from 'node:child_process';
import { experimental_patchConfig, unstable_readConfig } from 'wrangler';

const env = process.argv[2];
if (env !== 'preview' && env !== 'prod') {
  console.error('Usage: node scripts/ensure-resources.mjs <preview|prod>');
  process.exit(1);
}
const CONFIG = 'wrangler.jsonc';

const wrangler = (args) => execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Wrangler may print notices (proxy, banner) before its JSON. */
const parseJson = (out) => JSON.parse(out.slice(Math.min(...['[', '{'].map((c) => out.indexOf(c)).filter((i) => i >= 0))));
const fail = (message, error) => {
  console.error(`[ensure-resources] ${message}`);
  if (error) console.error(`${error.stdout ?? ''}${error.stderr ?? ''}` || error.message);
  process.exit(1);
};

const config = unstable_readConfig({ config: CONFIG, env });

// ─── D1 ───────────────────────────────────────────────────────────────────────
const db = config.d1_databases.find((d) => d.binding === 'DB');
if (!db?.database_name) fail(`No DB binding with a database_name in env "${env}"`);
try {
  wrangler(['d1', 'info', db.database_name, '--env', env, '--json']);
  console.log(`[ensure-resources] D1 ${db.database_name} exists`);
} catch (error) {
  const output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  if (!/couldn't find|not found|7404/i.test(output)) fail('Could not check the D1 database', error);
  console.log(`[ensure-resources] creating D1 ${db.database_name} (weur)`);
  try {
    wrangler(['d1', 'create', db.database_name, '--location', 'weur', '--no-update-config']);
  } catch (e) {
    fail('Could not create the D1 database', e);
  }
}

// ─── KV ───────────────────────────────────────────────────────────────────────
const kv = config.kv_namespaces.find((k) => k.binding === 'SESSIONS');
if (!kv) fail(`No SESSIONS KV binding in env "${env}"`);
if (kv.id) {
  console.log(`[ensure-resources] KV SESSIONS has a fixed id in ${CONFIG}`);
} else {
  const title = `${config.name}-sessions`;
  const find = () => {
    try {
      return parseJson(wrangler(['kv', 'namespace', 'list'])).find((ns) => ns.title === title);
    } catch (e) {
      return fail('Could not list KV namespaces', e);
    }
  };
  let namespace = find();
  if (!namespace) {
    console.log(`[ensure-resources] creating KV namespace ${title}`);
    try {
      // Without --env, so the title is exactly `title` (with --env wrangler prefixes it).
      wrangler(['kv', 'namespace', 'create', title]);
    } catch (e) {
      fail('Could not create the KV namespace', e);
    }
    namespace = find();
    if (!namespace) fail(`KV namespace ${title} was created but cannot be found`);
  } else {
    console.log(`[ensure-resources] KV ${title} exists`);
  }
  const index = config.kv_namespaces.indexOf(kv);
  const kvPatch = [];
  kvPatch[index] = { binding: 'SESSIONS', id: namespace.id };
  experimental_patchConfig(CONFIG, { env: { [env]: { kv_namespaces: kvPatch } } }, false);
  const check = unstable_readConfig({ config: CONFIG, env }).kv_namespaces.find((k) => k.binding === 'SESSIONS');
  if (check?.id !== namespace.id) fail(`Could not write the KV id into ${CONFIG}`);
  console.log(`[ensure-resources] KV SESSIONS → ${title} for this deploy`);
}
