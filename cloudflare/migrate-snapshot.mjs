import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const source = 'https://lynncellar.netlify.app';
const target = 'https://lynncellar.athenawlynn.workers.dev';
const snapshotPath = process.env.RUNNER_TEMP + '/cellar-snapshot.json';
const sqlPath = process.env.RUNNER_TEMP + '/cellar-snapshot.sql';
const tables = ['wines', 'archive'];
const chunkSize = 32 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const quote = value => "'" + value.replaceAll("'", "''") + "'";

async function get(base, path) {
  const res = await fetch(base + path, {signal: AbortSignal.timeout(30_000)});
  if (!res.ok) throw new Error('Read failed (' + res.status + ') at ' + base + path.split('?')[0]);
  return res;
}

if (process.argv[2] === 'capture') {
  const sql = [];
  const inventory = {};
  const photoKeys = new Set();
  for (const name of tables) {
    const raw = await (await get(source, '/api/' + name)).text();
    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) throw new Error('Expected a populated source list');
    const data = JSON.stringify(list);
    inventory[name] = {count: list.length, sha256: hash(data)};
    for (const [, key] of data.matchAll(/blob-key:([a-f0-9-]{36})/gi)) photoKeys.add(key);
    const statement = 'INSERT OR REPLACE INTO cellar_store (key, data) VALUES (' + quote(name) + ',' + quote(data) + ');';
    if (Buffer.byteLength(statement) > 99_000) throw new Error('Source list exceeds the snapshot import statement limit');
    sql.push(statement);
  }
  const photos = {};
  for (const key of photoKeys) {
    const res = await get(source, '/api/photos?key=' + encodeURIComponent(key));
    const type = res.headers.get('content-type')?.split(';')[0];
    if (!type?.startsWith('image/')) throw new Error('Unexpected source photo content type');
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length) throw new Error('Empty source photo');
    photos[key] = {sha256: hash(bytes), type};
    sql.push('DELETE FROM cellar_photo_chunks WHERE photo_key = ' + quote(key) + ';');
    sql.push('INSERT OR REPLACE INTO cellar_photos (key, content_type) VALUES (' + quote(key) + ',' + quote(type) + ');');
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.subarray(offset, offset + chunkSize).toString('hex');
      sql.push('INSERT INTO cellar_photo_chunks (photo_key, position, data) VALUES (' +
        quote(key) + ',' + offset / chunkSize + ",X'" + chunk + "');");
    }
  }
  await writeFile(sqlPath, sql.join('\n') + '\n', {mode: 0o600});
  await writeFile(snapshotPath, JSON.stringify({inventory, photos}), {mode: 0o600});
  console.log('Captured ' + inventory.wines.count + ' inventory records, ' +
    inventory.archive.count + ' archived records and ' + photoKeys.size + ' photos');
} else if (process.argv[2] === 'verify') {
  const {inventory, photos} = JSON.parse(await readFile(snapshotPath, 'utf8'));
  await get(target, '/');
  for (const name of tables) {
    const current = await (await get(target, '/api/' + name)).json();
    if (hash(JSON.stringify(current)) !== inventory[name].sha256) throw new Error(name + ' does not match snapshot');
  }
  for (const [key, photo] of Object.entries(photos)) {
    const res = await get(target, '/api/photos?key=' + encodeURIComponent(key));
    if (res.headers.get('content-type') !== photo.type ||
      hash(Buffer.from(await res.arrayBuffer())) !== photo.sha256) throw new Error('Migrated photo differs from snapshot');
  }
  console.log('Cloudflare homepage, inventory, archive, and all ' + Object.keys(photos).length + ' photos match the source snapshot');
} else {
  throw new Error('Expected capture or verify');
}
