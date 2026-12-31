#!/usr/bin/env bash
# Open a pull request if Babia's live tool list differs from the copy on main, or
# bring the open one up to date. The two jobs in .github/workflows/tools.yml run it.
#
#   update-pr.sh prepare <folder> [url of the list]
#   update-pr.sh publish <folder>
#
# "prepare" runs the project's code and its packages. "publish" has the token that
# can write, and runs in a job of its own, so that no package sees the token.
set -euo pipefail

bot="github-actions[bot]"

prepare() {
  local out=$1
  shift
  mkdir -p "$out"
  bun run scripts/generate.ts --release "$out/body.md" "$@"
  if [[ ! -f $out/body.md ]]; then
    echo "The live list and main are the same."
    echo "same" >"$out/result"
    return 0
  fi
  {
    echo
    if bun run ci >"$out/ci.txt" 2>&1; then
      echo "\`bun run ci\` passed."
    else
      echo "**\`bun run ci\` failed:**"
      echo
      # Indented, so that nothing in the log ends the block.
      grep -E "^\(fail\)|error" "$out/ci.txt" | head -20 | sed 's/^/    /' || true
    fi
    echo
    echo "GitHub runs no checks on a commit that a workflow pushed. They run when a person pushes to this branch."
  } >>"$out/body.md"
  cp package.json src/generated/tools.json "$out"
  echo "changed" >"$out/result"
}

publish() {
  local out=$1 main found pr="" branch="" old="" new version
  # An old run that somebody starts again must not bring back an old main.
  # This asks GitHub, because the checkout sets origin/main to the commit of the run.
  main=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
  if [[ $(git rev-parse HEAD) != "$main" ]]; then
    echo "::warning::main has newer commits, so this run changes nothing. Start the workflow again."
    return 0
  fi

  found=$(gh pr list --base main --state open --limit 100 \
    --json number,headRefName,isCrossRepository --jq '.[]
      | select((.isCrossRepository | not) and (.headRefName | startswith("tools-update-")))
      | "\(.number) \(.headRefName)"')
  read -r pr branch <<<"$found"
  if [[ $pr ]]; then
    old=$(git rev-parse --verify "refs/remotes/origin/$branch")
    # A newer list replaces the pull request, but never the work of a person.
    # An amended commit keeps its author, so the committer counts too.
    if [[ $(git log --format=%an%n%cn "origin/main..$old" | grep -cvxF "$bot") != 0 ]]; then
      echo "::warning::Pull request $pr has commits of a person, so it stays as it is. Run 'bun run generate' there before the merge."
      return 0
    fi
  fi
  if [[ $(<"$out/result") == same ]]; then
    if [[ $pr ]]; then
      echo "::warning::The live list and main are the same again. Close pull request $pr, if nobody needs it."
    fi
    return 0
  fi

  # Always a new branch from main. GitHub refuses a push from a workflow that
  # brings a workflow file of main into a branch that is there already.
  new=tools-update-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}
  git switch -q -C "$new"
  cp "$out/package.json" package.json
  cp "$out/tools.json" src/generated/tools.json
  version=$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' package.json)
  git config user.name "$bot"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  git commit -qm "Update Babia's tools, and release $version" package.json src/generated/tools.json
  if [[ $pr ]] && git diff --quiet "$old" HEAD; then
    echo "Pull request $pr has this list."
    gh pr edit "$pr" --body-file "$out/body.md"
    return 0
  fi

  gh auth setup-git
  if [[ $pr ]]; then printf '\nThis replaces #%s.\n' "$pr" >>"$out/body.md"; fi
  git push -q origin "$new"
  if ! gh pr create --base main --head "$new" --title "Update Babia's tools ($version)" --body-file "$out/body.md"; then
    git push -q origin --delete "$new"
    return 1
  fi
  # Without its branch, GitHub closes the old pull request. The lease keeps the
  # branch, and so the pull request, if a person pushed to it since the checkout.
  if [[ $pr ]] && ! git push -q --force-with-lease="$branch:$old" origin --delete "$branch"; then
    echo "::warning::Pull request $pr is still open, because its branch changed."
  fi
}

# On one line: "publish" switches the branch, and Bash reads a script as it goes.
"$@"; exit
