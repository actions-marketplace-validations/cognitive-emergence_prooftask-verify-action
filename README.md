# Verify ProofTask Acceptance Record

Check that a file in a pull request or release is the exact delivery a buyer accepted. This GitHub Action verifies a signed [ProofTask](https://prooftask.com/) Result Record offline, follows its current acceptance decision to the reviewed submission, and compares the SHA-256 of your file with the digest the buyer checked. A modified signature or the wrong revision fails the step and annotates the check with the reason.

## Use in a PR or release

Save the exported Result Record and the exact delivery file in your checkout, or download your build artifact to the workspace first. Adjust the paths to match your project. The action streams the file locally and requires no API key.

```yaml
name: Verify accepted delivery
on:
  pull_request:
  release:
    types: [published]

permissions:
  contents: read

jobs:
  acceptance:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6
        with:
          persist-credentials: false
      - uses: cognitive-emergence/prooftask-verify-action@v1.0.0
        with:
          record: evidence/result-record.json
          artifact: delivery/workflow.json
          recorded-name: workflow.json
```

Set the `acceptance` job as a required check to enforce it before merging. A `release.published` run checks an already published release. To gate publication, run the verification on the exact staged release asset in your tag or manual release workflow, and make the publishing job depend on it with `needs: acceptance`. If a release asset differs from the tagged source, download or build those asset bytes before calling the action.

## Inputs and outputs

| Input | Purpose |
| --- | --- |
| `record` (required) | Full exported ProofTask Result Record JSON or full Conformity package with supporting events. Maximum 17 MiB. |
| `artifact` (required) | One delivery file to hash byte for byte. Run the action once per required file. |
| `recorded-name` | Require the exact recorded file name as well as its digest. Useful for a release with several files. |
| `trust-policy` | Override the bundled production trust snapshot with a separately trusted ProofTask bundle or a Conformity issuer policy for a bare package. Use a reviewed policy from a protected ref. |

File inputs are relative to the workspace. On success, `artifact-sha256` contains the lowercase hex digest, and `delivery-version` contains the signed revision number. On failure the action exits with code 1. For example, `RECORD_VERIFICATION_FAILED` includes the verifier's reason when available, and `DELIVERY_VERSION_MISMATCH` includes the supplied digest and accepted revision.

## What a pass establishes

The issuer signature verified under the selected policy. The signed decision records acceptance, and the submitted and buyer-checked file digests for that revision both match the supplied file. Earlier rejected revisions, incomplete evidence and untrusted issuers fail. The action verifies the historical decision offline. Live revocation status, commercial performance, legal authority and payment require separate evidence.

For an enforced check, protect the workflow, the issuer policy and the purchase or project context that selects the expected record. Pin the action to the commit for the release you reviewed. Use a separately obtained trust bundle for newer approved issuer keys or release attestations when the bundled snapshot predates the record. Keep confidential records in private storage accessible to the runner.

## Reproduce the example

The [public client sign-off example](https://github.com/cognitive-emergence/prooftask-integrations/tree/e9687a2676aa5335d0ac3363335442b7a3fb3048/n8n/examples/client-signoff) includes a signed record, a demonstration issuer policy and two workflow revisions. The client requested changes to revision 1 and accepted revision 2. The tests check both revisions against the same record and also damage the issuer signature while preserving the package file checksum.

With Node.js 24 and the linked example checked out locally, run:

```sh
node test/prepare.mjs /path/to/prooftask-integrations/n8n/examples/client-signoff
node --test test/action.test.mjs
```

## Verifier and trust provenance

The action vendors the unmodified [ProofTask SDK verifier](https://github.com/cognitive-emergence/prooftask-sdk/blob/3eef16accb2f536941f1d45debbedb5ff59ec7cb/verifiers/verify-conformity.mjs) and a public [production trust snapshot](https://github.com/cognitive-emergence/prooftask-continuity/blob/e022b977cb8797eb37f645659e4e263e455d1496/keys/prooftask-trust-bundle.json). Both upstream projects and this action use the Apache License 2.0.
