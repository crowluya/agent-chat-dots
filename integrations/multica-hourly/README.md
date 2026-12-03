This extension restores selected-day hourly usage on the deployed Multica **v0.8.2** baseline. `baseline.json` pins its source commit, immutable official image and isolated PostgreSQL test image. The former v0.7.0 extension was deployed on 2026-10-27; replacing it with the official v0.8.2 image on 2026-11-11 dropped the custom route. Preserve the extension when upgrading.

`GET /api/dashboard/usage/hourly?date=YYYY-MM-DD&tz=IANA_ZONE[&end=YYYY-MM-DD][&runtime_id=UUID]` reads the same `task_usage_hourly` rollup as the daily report. The optional `end` is inclusive and echoed in the response. With no `end`, the report covers the selected local day. The workspace report includes historical rollup rows independently of the current runtime roster. Runtime detail applies the native visibility gate. Repeated DST hours merge, and fractional-offset zones retain the UTC-hour resolution of the rollup.

The native public config declares `selected_day_hourly_usage_supported: true`. Agent Chat Sol exposes this boolean in `/app/config` under `backendCompatibility.selectedDayHourlyUsageSupported`; an absent, non-boolean or unavailable declaration fails the release gate. This is a capability diagnostic, independent of the advisory version-label check.

Use a dedicated clean checkout at the pinned native source. Apply refuses other revisions, dirty checkouts and existing extension files:

```sh
node integrations/multica-hourly/apply.mjs <native-checkout> --apply
GOTOOLCHAIN=go1.27.3 node integrations/multica-hourly/verify-handler.mjs <native-checkout>
node integrations/multica-hourly/verify-sql.mjs
node integrations/multica-hourly/build.mjs <native-checkout> <release-directory>
```

Handler checks create and migrate their own disposable PostgreSQL database with the pinned official migrator. They require actual execution of selected-day, privacy, calendar-day and capability tests, also running existing public-config tests; skips fail verification. SQL checks use a separate disposable database. These tools never connect to the production database. Use the built native router check (`go test ./cmd/server -run '^$'`), the application tests and build before publishing.

The build derives from the exact official image, changes only `/app/server`, and preserves the official migrator, entrypoint and all other binaries. `manifest.json` attests the source, bundle, binary and resulting image; the image carries matching extension labels. `release-contract.mjs` rejects stock-image replacement, unknown source and changed native image configuration.

After the application code is committed and reviewed, the authorized operator can publish the native image and the matching application diagnostic:

```sh
python3 integrations/multica-hourly/deploy.py <release-directory>/manifest.json
# Publish the matching Agent Chat Sol release with the capability diagnostic.
APP_HTTPS_ORIGIN=https://agent-chat.example.invalid node integrations/multica-hourly/verify-release.mjs <release-directory>/manifest.json
```

Replace the example URL with the actual Agent Chat Sol entry point. The build also records this origin in the manifest if `APP_HTTPS_ORIGIN` is set there.

To update an existing hourly image, pass `--previous-manifest <active-release>/manifest.json` so the tool checks its running image and Compose pin. Use `--dry-run` to check the inputs before deployment. Native deployment compares the running image with the reviewed baseline, preserves the complete environment/host configuration and upload volume, retains the original container stopped for rollback, and verifies workspace access with the injected `MULTICA_CLI_PATH`. Sensitive operational backups stay mode 0600 outside the repository. It updates only the backend image and pull policy in the existing Compose file, adding extension provenance; ordinary Compose recreation then retains the custom image. A later native version requires updating the lock, porting the extension and passing the same gates before replacing this managed image. Do not run an unrelated official-image replacement as an upgrade of this extension.

`guard/verify-release.mjs` is retained inside the release directory and referenced by the active Compose metadata. It checks the running image and Compose pin as well as image attestation and public capability. `deployment.json` records the stopped rollback container. Rollback restores that container and the saved Compose file; it does not downgrade or rewrite the database. Check that the named running container is the candidate recorded in the manifest before stopping it. Production account verification must use the requesting member's authenticated application session; test fixtures are not evidence of that account's totals.
