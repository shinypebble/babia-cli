#!/usr/bin/env bash
# Say in $GITHUB_OUTPUT if package.json has a version to release. A push that did
# not change the version is no release, because the version can wait for its
# approval on npm, and npm refuses the same version a second time.
set -euo pipefail

name=$(node -p 'require("./package.json").name')
version=$(node -p 'require("./package.json").version')

if [[ ${BEFORE:-} ]]; then
  before=$(git show "$BEFORE:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')
  if [[ $before == "$version" ]]; then
    echo "This push did not change the version."
    exit 0
  fi
fi

# npm answers with an error for a version that it does not have, and also if it is down.
published=$(npm view "$name" versions --json)
if node -e 'process.exit([].concat(JSON.parse(process.argv[1])).includes(process.argv[2]) ? 0 : 1)' "$published" "$version"; then
  echo "npm has $version already."
  exit 0
fi
echo "$version is new."
echo "new=true" >>"$GITHUB_OUTPUT"
