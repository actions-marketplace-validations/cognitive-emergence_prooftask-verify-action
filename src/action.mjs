import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const vendor = fileURLToPath(new URL('../vendor/', import.meta.url));
const verifier = join(vendor, 'verify-conformity.mjs');
const input = name => process.env['INPUT_' + name] || '';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const MiB = 1024 * 1024;

class CheckError extends Error {}
function fail(code, detail) { throw new CheckError(code + ': ' + detail); }

async function workspaceFile(workspace, name, limit = Infinity) {
  const value = input(name);
  if (!value || isAbsolute(value)) fail('INPUT_INVALID', name + ' must be a workspace-relative file path.');
  const path = await realpath(resolve(workspace, value)).catch(() => null);
  const rel = path && relative(workspace, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    fail('INPUT_UNAVAILABLE', name + ' must resolve to an existing file inside the workspace.');
  const info = await stat(path);
  if (!info.isFile() || info.size > limit) fail('INPUT_INVALID', name + ' is not a regular file within its size limit.');
  return path;
}

function reasonCodes(report) {
  const values = report?.reasonCodes ?? report?.reasons ?? [report?.error];
  return Array.isArray(values) ? values.filter(s => typeof s === 'string' && /^[A-Z][A-Z_0-9]{1,100}$/.test(s)).slice(0,6).join(', ') : '';
}

// The verifier gets the exact bytes subsequently inspected and no runner environment or network access.
function verify(recordPath, trustPath) {
  let result;
  try {
    result = execFileSync(process.execPath, ['--permission', '--allow-fs-read=' + dirname(recordPath),
      '--allow-fs-read=' + verifier, verifier, recordPath, trustPath], {
      env: {}, encoding: 'utf8', timeout: 60000, maxBuffer: 64 * MiB, stdio: ['ignore','pipe','pipe']
    });
  } catch (error) {
    let report;
    try { report = JSON.parse(error.stdout || error.stderr); } catch {}
    const reason = reasonCodes(report);
    fail('RECORD_VERIFICATION_FAILED', 'Issuer signature, trust policy or record integrity could not be verified.' + (reason ? ' ' + reason : ''));
  }
  const report = JSON.parse(result);
  const conformity = report.conformity ?? report;
  if ((report.outcome ?? report.status) !== 'VERIFIED_WITH_LIMITATIONS' ||
      conformity.status !== 'VERIFIED_WITH_LIMITATIONS' || conformity.closure !== 'COMPLETE')
    fail('RECORD_INCOMPLETE', 'A verified record with complete signed evidence is required.');
  if (report.reasonCodes?.includes('CURRENT_STATUS_HISTORY_CHANGED'))
    fail('RECORD_SUPERSEDED', 'The issuer reports that the signed history has changed.');
  return conformity;
}

function acceptedFiles(record, report) {
  const wrappers = ['prooftask.result-review/v1','prooftask.buyer-record-review/v1','prooftask.participation-copy/v1'];
  const pkg = wrappers.includes(record.schema) ? record.record : record;
  if (pkg?.schema !== 'https://humanjudgment.org/ns/conformity-package/1.0')
    fail('RECORD_FORMAT_UNSUPPORTED', 'Export a full ProofTask acceptance Result Record.');
  const files = new Map(pkg.files.map(f => [f.path, f]));
  const token = files.get('record.sd-jwt');
  const compact = Buffer.from(token.data, 'base64url').toString('utf8').split('~')[0];
  const claims = JSON.parse(Buffer.from(compact.split('.')[1], 'base64url'));
  const current = claims.current;
  const decision = claims.decisions?.find(d => d.reference.id === current?.decisionId);
  const delivery = claims.deliveries?.find(d => d.reference.id === current?.deliveryId);
  if (current?.state !== 'CONFORM' || !decision || decision.action !== 'ACCEPT' ||
      !delivery || decision.deliveryId !== delivery.reference.id || decision.manifestDigest !== delivery.manifestDigest)
    fail('DELIVERY_NOT_ACCEPTED', 'The current signed decision must accept the selected delivery.');
  function event(entry, kind) {
    const commitment = report.commitments?.jepEvents?.find(c => c.sha256 === entry.eventDigest);
    const file = files.get(commitment?.path);
    const bytes = file && Buffer.from(file.data, 'base64url');
    if (!bytes || 'sha256:' + sha256(bytes) !== entry.eventDigest)
      fail('SIGNED_EVENT_MISSING', 'The signed ' + kind + ' event could not be matched to its committed bytes.');
    const workflow = JSON.parse(bytes).ext?.['com.prooftask.workflow'];
    if (workflow?.workflow_kind !== kind || 'urn:uuid:' + workflow.workflow_event_id !== entry.reference.id)
      fail('SIGNED_EVENT_MISMATCH', 'The signed ' + kind + ' event does not identify the selected revision.');
    return workflow.payload;
  }
  const submission = event(delivery, 'SUBMIT');
  const review = event(decision, 'REVIEW');
  if (review.action !== 'ACCEPT' || 'urn:uuid:' + review.submissionId !== decision.deliveryId)
    fail('REVIEW_MISMATCH', 'The buyer review does not accept this delivery.');
  const matches = [];
  for (const item of submission.items ?? []) {
    const checks = (review.criteria ?? []).filter(c => c.criterionId === item.criterionId && c.verdict === 'MET');
    for (const file of item.files ?? []) {
      if (/^[0-9a-f]{64}$/.test(file.sha256) && checks.some(c => c.checkedFiles?.some(
        f => f.sha256 === file.sha256 && f.name === file.name))) matches.push(file);
    }
  }
  if (!matches.length) fail('CHECKED_FILE_MISSING', 'The accepted revision contains no file digest confirmed by the buyer.');
  const version = delivery.reference.version;
  if (!Number.isSafeInteger(version) || version < 1) fail('DELIVERY_VERSION_INVALID', 'The accepted revision must identify its version.');
  return { files: matches, version };
}

async function main() {
  const workspace = await realpath(process.env.GITHUB_WORKSPACE || process.cwd());
  const recordPath = await workspaceFile(workspace, 'RECORD', 17 * MiB);
  const artifact = await workspaceFile(workspace, 'ARTIFACT');
  const policyPath = input('TRUST-POLICY') ? await workspaceFile(workspace, 'TRUST-POLICY', MiB) : join(vendor, 'prooftask-trust-bundle.json');
  const raw = await readFile(recordPath);
  const temp = await mkdtemp(join(tmpdir(), 'prooftask-verify-'));
  try {
    const record = join(temp, 'record.json'), trust = join(temp, 'trust.json');
    await writeFile(record, raw, {mode: 0o600});
    await writeFile(trust, await readFile(policyPath), {mode: 0o600});
    const report = verify(record, trust);
    const accepted = acceptedFiles(JSON.parse(raw), report);
    const name = input('RECORDED-NAME');
    const eligible = accepted.files.filter(f => !name || f.name === name);
    if (!eligible.length) fail('RECORDED_NAME_MISMATCH', 'The named file was not checked in the accepted delivery.');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(artifact)) hash.update(chunk);
    const digest = hash.digest('hex');
    if (!eligible.some(f => f.sha256 === digest))
      fail('DELIVERY_VERSION_MISMATCH', 'Artifact SHA-256 ' + digest + ' does not match the buyer-checked file in accepted revision ' + accepted.version + '.');
    console.log('Verified issuer signature and buyer-checked file for accepted revision ' + accepted.version + '. SHA-256 ' + digest);
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,
      'artifact-sha256=' + digest + '\ndelivery-version=' + accepted.version + '\n');
  } finally { await rm(temp, {recursive: true, force: true}); }
}
main().catch(error => {
  const message = error instanceof CheckError ? error.message : 'VERIFICATION_ERROR: Could not read or interpret the signed record or local files.';
  console.error('::error::' + message);
  process.exitCode = 1;
});
