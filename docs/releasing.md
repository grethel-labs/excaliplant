# Releasing

Releases are automated and driven by pull request labels.

```text
PR opened ──► pr-labels.yml   exactly one release:* label (derived from the branch name if missing)
          ──► ci.yml          format, types, docs drift, audit, tests (Node 20/22/24 × Linux, macOS, Windows), pack + smoke install
merge     ──► release.yml     label of the merged PR → next version from the latest v* tag
                              → full gate → npm version (runner only) → pack + smoke
                              → npm publish --provenance → tag + GitHub release
                                (tarball and skill archives with SHA256SUMS, Sigstore
                                bundles and provenance) → major tag v1 moves to it
                              → plugin-release job: one commit on the generated branch
                                `plugin-release` + tag plugin-release-vX.Y.Z (fast-forward, no force)
          ──► pages.yml       after release.yml: rebuild the gallery with the version now on npm
```

| Label           | Effect on merge           |
| --------------- | ------------------------- |
| `release:major` | `1.4.2` → `2.0.0`         |
| `release:minor` | `1.4.2` → `1.5.0`         |
| `release:patch` | `1.4.2` → `1.4.3`         |
| `release:none`  | merged without publishing |

Branch names containing `MAJOR`, `MINOR`, `PATCH` or `NONE` get the matching
label automatically; otherwise `release:patch` is applied.

The version is planned by the shared
[grethel-labs release actions](https://github.com/grethel-labs/.github/blob/main/actions/README.md),
the same in every grethel-labs repository. The label is the least bump: a commit since
the last tag whose subject is a Conventional Commit (`feat:` minor, `fix:` patch, `feat!:`
or a `BREAKING CHANGE:` footer major) can raise it, and a `Release-As: X.Y.Z` footer names
the version. `release:none` always holds the release back. The release notes list the
Conventional Commits; hand-written notes in `docs/releases/X.Y.Z.md` come first.

## Design decisions

- **Tags are the source of truth.** `package.json` keeps `0.0.0-development`; the release job sets the real version only inside the runner. Nothing is committed or force-pushed back to `main`, so branch protection stays strict and no bot keys are needed.
- **Idempotent.** Re-running a release skips an already published npm version and an existing GitHub release.
- **Plugin branch.** The plugin directories need a versioned ref, so job `plugin-release` (after `publish`, `contents: write`, no secret besides `GITHUB_TOKEN`) adds a commit with the versioned plugin files to the generated branch `plugin-release` and tags it `plugin-release-vX.Y.Z`. It never touches `main` and a failure does not undo the npm release; re-running is idempotent. See [`docs/publishing.md`](publishing.md#versioned-plugin-branch).
- **Manual releases.** `Actions → Release → Run workflow` with a bump input (`patch`, `minor`, `major`) releases as if the merged PR had that label. The default, `plan-only`, publishes nothing and shows in the run summary what the next release would be.
- **Major tag.** Each release moves the Git tag `v1` to the newest `1.x.y` release (`v2` once there is a 2.0.0). Release tags `vX.Y.Z` never move.
- **Checking a release file.** `sha256sum -c SHA256SUMS`, `gh attestation verify <file> --repo grethel-labs/excaliplant`, and `python -m sigstore verify github <file> --bundle <file>.sigstore.json --repository grethel-labs/excaliplant --ref refs/heads/main`.
- **Workflow changes.** GitHub does not let `GITHUB_TOKEN` create a tag on a commit that changes `.github/workflows/`. If such a PR is released, npm publishing still succeeds and the job prints the `gh release create …` command a maintainer runs once. Prefer `release:none` for CI-only PRs.

## npm authentication

Publishing uses npm **trusted publishing** (OIDC): npmjs.com trusts
`grethel-labs/excaliplant`, workflow `release.yml`, environment `npm`. The job
requests a short-lived identity token (`id-token: write`), so no npm token is
stored in GitHub. Provenance statements are generated automatically.

If the trusted publisher configuration on npmjs.com is removed or changed,
publishing fails with `E404`/`E403` on the `PUT` request; restore the
configuration rather than adding a token.
