# Maintainer release process

The packages are published independently with npm Trusted Publishing. Access
0.1.2 and PostgreSQL Store 0.2.0 are already available with provenance. Their
source tags and registry versions are historical release records.

| Package | Next source tag | Workflow |
| --- | --- | --- |
| @fiberlatch/access | access-v0.2.0 | release-access.yml |
| @fiberlatch/postgres-store | postgres-store-v0.3.0 | release-postgres-store.yml |

1. Use a PR into protected master. Run the Node 22 and 24 validation jobs and
   the PostgreSQL recovery job. For changes to live settlement or fulfillment,
   run the [fresh testnet lifecycle](lifecycle-testnet.md).
2. Merge through the normal PR workflow. Create each annotated tag at the
   approved commit that passed both required checks and is reachable from
   master. The fixed-package release workflows must be present at that commit.
3. Dispatch each workflow at its package tag with the exact version, approved
   SHA and the confirmation string in its workflow inputs. Use Access first for
   a coordinated upgrade. The workflow checks source identity, ancestry, CI and
   registry availability, then verifies packed consumers before publish.
4. Check exact public version, dist-tag, provenance and a clean registry
   install. If publication is ambiguous, query the exact registry version
   before retrying. npm versions are single-use.
5. Publish GitHub release notes from the same tags after verifying the registry
   packages. Review draft assets before publishing an immutable release.

The npm publisher records use the workflow filenames above, repository
`Ticoworld/fiber-latch`, and GitHub-hosted runners. The verification job has
read-only permissions. The publish job requests OIDC and publishes once without
a long-lived npm token. Keep configuration aligned with the
[npm Trusted Publishing guide](https://docs.npmjs.com/trusted-publishers/).

For PostgreSQL Store, packed consumers check both JS module formats and all
three migration resources. Apply migration 001 for receipt persistence,
002 for the outbox and 003 for variable-unit grants. Applications own migration
execution. Mainnet rollout, liquidity and spending are separate operator
decisions.
