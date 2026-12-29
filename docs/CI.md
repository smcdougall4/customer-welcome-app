# CI/CD

Built on Adobe's `aio app add ci` workflows. The Adobe actions
(`aio-cli-setup-action`, `aio-apps-action`) and their auth contract are unchanged.

## Triggers

| Workflow | Trigger | Environment | Deploys |
|---|---|---|---|
| `pr_test.yml` `checks` | every pull request, forks included | none (no secrets) | no |
| `pr_test.yml` `stage-test` | same-repo pull requests only | `stage` (no reviewer) | no |
| `deploy_stage.yml` | push to `main`, or manual run with a `ref` | `stage-deploy` (reviewer required) | Stage |
| `deploy_prod.yml` | published GitHub Release | `production` (own reviewer) | Production, not run in this lab |

`pull_request_target` is never used. Stage and Production deploys each have a
concurrency group, so two runs can't target the same workspace at once.

## GitHub Environments

- `stage`: Stage workspace values for trusted PR tests. No reviewer.
- `stage-deploy`: the same Stage values. Reviewer required.
- `production`: separate Production workspace values and its own reviewer. No PR or
  Stage job references it.

Secret names are the ones the workflows reference (`CLIENTID`, `CLIENTSECRET`,
`TECHNICALACCID`, `TECHNICALACCEMAIL`, `IMSORGID`, `SCOPES`, `AIO_RUNTIME_*`,
`AIO_PROJECT_*`). Values go straight into GitHub Settings, never into Git, an
issue, a PR or an AI prompt.

## Credential ownership and rotation

| Environment | Owner | Created | Rotate by | Revoke |
|---|---|---|---|---|
| `stage`, `stage-deploy` | Sam McDougall | when first populated | 90 days after creation | Developer Console → Stage workspace → OAuth Server-to-Server → rotate the client secret, then update both environments |
| `production` | release owner (not populated in this lab) | n/a | 90 days | same, on the Production workspace |

## Verifying Stage

After the `stage-deploy` job is approved and finishes:

1. `aio runtime action list` on the Stage namespace shows the new action versions.
2. Register a synthetic customer and confirm the handler delivers the welcome
   payload (Lab 9 smoke test, with a `capture_id`).

## Rollback

Run **AIO App CI - Stage** manually (Actions → Run workflow) with `ref` set to the
last known-good commit SHA. It validates that commit, waits for the
`stage-deploy` reviewer, then redeploys it. Then deploy the current `main` again
to restore it.
