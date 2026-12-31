#!/usr/bin/env bash
# Make a GitHub release for each public version on npm that has none. The commit
# comes from npm's provenance, because main can be ahead of the published version.
#
#   github-release.sh [--dry-run]
set -euo pipefail

dry=${1:-}
if [[ $# -gt 1 || ($# -eq 1 && $dry != --dry-run) ]]; then
  echo "Usage: github-release.sh [--dry-run]" >&2
  exit 2
fi
name=$(jq -r .name package.json)
registry=https://registry.npmjs.org
failed=0

# Leave this version out, go on with the others, and end with an error.
skip() {
  echo "$1" >&2
  failed=1
}

git fetch --quiet --tags origin main
package=$(curl -fsS --retry 3 "$registry/$name")
versions=$(jq -r '.versions | keys_unsorted[]' <<<"$package")
latest=$(jq -r '."dist-tags".latest' <<<"$package")
releases=$(gh release list --limit 1000 --json tagName --jq '.[].tagName')

while read -r version; do
  tag="v$version"
  if grep -qxF "$tag" <<<"$releases"; then continue; fi
  # npm's own placeholder, from before the first version.
  if [[ $version == 0.0.0-* ]]; then continue; fi

  if ! commit=$(curl -fsS --retry 3 "$registry/-/npm/v1/attestations/$name@$version" | jq -r '
    [.attestations[] | select(.predicateType | startswith("https://slsa.dev/provenance/"))][0]
    | .bundle.dsseEnvelope.payload | @base64d | fromjson
    | .predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit'); then
    skip "npm gave no provenance for $version. Make its release by hand."
    continue
  fi
  if [[ ! $commit =~ ^[0-9a-f]{40}$ ]] || ! git merge-base --is-ancestor "$commit" origin/main; then
    skip "The commit of $version on npm is not on main: $commit"
    continue
  fi
  if [[ $(git show "$commit:package.json" | jq -r .version) != "$version" ]]; then
    skip "package.json at $commit does not have version $version."
    continue
  fi
  # GitHub takes a tag that exists as it is, and ignores --target.
  if tagged=$(git rev-parse -q --verify "refs/tags/$tag^{commit}") && [[ $tagged != "$commit" ]]; then
    skip "The tag $tag is on $tagged, but npm has $commit."
    continue
  fi

  echo "$tag is on npm and has no release. Its commit is $commit."
  if [[ $dry == --dry-run ]]; then continue; fi
  # Without --latest, GitHub calls the release that was made last the latest one.
  flags=(--latest=false)
  if [[ $version == "$latest" ]]; then flags=(--latest); fi
  if [[ $version == *-* ]]; then flags=(--latest=false --prerelease); fi
  # GitHub refuses this token if a workflow file of the commit changed on main since
  # then. No permission of the token helps, so a person makes that release.
  gh release create "$tag" --target "$commit" --title "$version" --generate-notes "${flags[@]}" \
    --notes "On npm: https://www.npmjs.com/package/$name/v/$version" ||
    skip "GitHub did not make the release of $version. If this stays, run scripts/github-release.sh on your own computer."
done <<<"$versions"

exit "$failed"
