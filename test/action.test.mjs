import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const fixtures = resolve('test/fixtures');
function run(fields = {}) {
  return spawnSync(process.execPath, ['src/action.mjs'], {encoding: 'utf8', env: {
    GITHUB_WORKSPACE: fixtures, INPUT_RECORD: 'result-record.json', INPUT_ARTIFACT: 'workflow-v2.json',
    'INPUT_TRUST-POLICY': 'demo-trust.json', ...fields
  }});
}
test('publishes the exact accepted digest and signed delivery version', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'prooftask-output-'));
  try {
    const output = join(temp, 'output');
    const r = run({GITHUB_OUTPUT: output});
    assert.equal(r.status, 0, r.stderr);
    assert.equal(await readFile(output, 'utf8'), 'artifact-sha256=a80d8bc77a26007aa66074c0b67e8f060f7ee8e52a81ed393067a855c40fdfff\ndelivery-version=2\n');
  } finally { await rm(temp, {recursive: true, force: true}); }
});
for (const [name, fields, reason] of [
  ['previously rejected revision', {INPUT_ARTIFACT:'workflow-v1.json'}, /DELIVERY_VERSION_MISMATCH/],
  ['corrupt issuer signature', {INPUT_RECORD:'invalid-signature.json'}, /RECORD_VERIFICATION_FAILED:.*SIGNATURE/],
  ['example issuer under production trust', {'INPUT_TRUST-POLICY':''}, /RECORD_VERIFICATION_FAILED/],
  ['wrong signed file name', {'INPUT_RECORDED-NAME':'workflow-v1.json'}, /RECORDED_NAME_MISMATCH/],
  ['missing file', {INPUT_ARTIFACT:'missing.json'}, /INPUT_UNAVAILABLE/],
  ['file outside checkout', {INPUT_ARTIFACT:'../../action.yml'}, /INPUT_UNAVAILABLE/]
]) {
  test('rejects ' + name, () => {
    const r = run(fields);
    assert.equal(r.status, 1);
    assert.match(r.stderr, reason);
  });
}
