// Check the four published synthetic files against their pinned digests before use.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const base = process.argv[2];
if (!base) throw Error('Pass the path to the public client-signoff fixture directory.');
const hashes = {
  'result-record.json': '4ce2291b7750b32b63e09713eda1201498c07374b568b680d10909583b0d5521',
  'demo-trust.json': 'a5380f89107a8f2d4c5805caf8d5e491b9c139ac436edbab166ea0097d330180',
  'workflow-v1.json': '3de18fc461737060bf04f689142b40fd61fe28e1d6d4ee9e7a1cd742599867a3',
  'workflow-v2.json': 'a80d8bc77a26007aa66074c0b67e8f060f7ee8e52a81ed393067a855c40fdfff'
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir('test/fixtures', {recursive: true});
for (const [name, expected] of Object.entries(hashes)) {
  const bytes = await readFile(join(base, name));
  if (hash(bytes) !== expected) throw Error('Fixture digest mismatch: ' + name);
  await writeFile('test/fixtures/' + name, bytes);
  if (name !== 'result-record.json') continue;
  const record = JSON.parse(bytes);
  const file = record.files.find(f => f.path === 'record.sd-jwt');
  const [jwt, ...disclosures] = Buffer.from(file.data, 'base64url').toString().split('~');
  const [header, payload, signature] = jwt.split('.');
  const changed = Buffer.from(signature, 'base64url');
  changed[0] ^= 1;
  const corrupt = Buffer.from([[header, payload, changed.toString('base64url')].join('.'), ...disclosures].join('~'));
  file.data = corrupt.toString('base64url');
  file.sha256 = 'sha256:' + hash(corrupt); // Keep the outer file hash valid so signature verification is exercised.
  await writeFile('test/fixtures/invalid-signature.json', JSON.stringify(record));
}
