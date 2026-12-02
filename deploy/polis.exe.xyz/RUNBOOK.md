# Preview Pipeline Initial Rollout

Once merged into `main`, commits that pass CI deploy automatically to https://polis.exe.xyz. Failed post-switch checks roll back automatically and mark the workflow run red. Production remains completely separate and only deploys on explicit owner authorization.

## Before Enabling

1. After merging the first layer into `main`, the operator deploys once from a laptop following [README.md](README.md). Read `version.json` over the public URL and run the read-only smoke check. Confirm that two consecutive pushes to `main` finish `Verify` and upload their respective release artifacts.
2. From a reviewed release, the operator installs the backup script and timer, then registers the self-hosted runner per [README.md](README.md). Verify that a backup succeeds, the runner comes back online across a reboot, and fork workflow settings and runner repository access scope are recorded.
3. Once the owner confirms the preview runner trust boundary and the acceptance plan below, merge the second layer enabling the workflow.

## Six-Step Acceptance

Record the workflow run URLs and observed outcomes for every step in the PR.

1. Merge a small change and confirm the workflow triggers automatically, and both the run summary and public `/version.json` report that commit SHA.
2. Create a test identity and test records before step 1; after the update, verify that the identity, records, and city DID are intact.
3. While release `W` is deploying, let `X` and `Y` both pass CI with newer commit `Y` finishing before `X`. Confirm `W` finishes cleanly and `Y` is what ultimately ends up live. Also verify that jobs queue when the runner goes briefly offline and resume when it reconnects.
4. Merge a commit that passes CI but deliberately writes a mismatched `version.json`. Confirm the previous release is restored, the workflow run fails red, and the actor receives a GitHub notification. Revert the test commit afterward.
5. Trigger a manual deploy from Actions targeting a retained older SHA on disk and confirm it switches without rebuilding. Then pick an evicted SHA older than the retention window and confirm the hosted runner rebuilds, installs, and verifies it cleanly. Return to current `main` afterward.
6. Run a preview backup while the host is live. Restore into an empty directory per [README.md](README.md), boot an isolated host instance on a side port, and verify the city DID and the records from step 2 while `/srv/pol-data` stays live.

## If Acceptance Fails

The owner disables **Deploy preview** on the Actions page while leaving CI and machine backups active. Deploy or switch manually from a laptop using the same build/install scripts, fix the issue, re-run the failed acceptance step, and re-enable the workflow.
