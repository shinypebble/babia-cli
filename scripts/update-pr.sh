#!/usr/bin/env bash
# Open a pull request if Babia's live tool list differs from the copy on main, and
# replace the open one if it has an older list. The two jobs in .github/workflows/tools.yml run it.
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
  local out=$1 main found pr branch old new version kept="" open=()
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
  # The newest is first. More than one is open if an earlier run could not close one.
  while read -r pr branch; do
    [[ $pr ]] || continue
    old=$(git rev-parse --verify "refs/remotes/origin/$branch")
    # A newer list replaces the pull request, but never the work of a person.
    # An amended commit keeps its author, so the committer counts too.
    if [[ $(git log --format=%an%n%cn "origin/main..$old" | grep -cvxF "$bot") != 0 ]]; then
      echo "::warning::Pull request $pr has commits of a person, so this run changes nothing. Run 'bun run generate' there before the merge."
      return 0
    fi
    open+=("$pr $branch $old")
  done <<<"$found"
  if [[ $(<"$out/result") == same ]]; then
    if ((${#open[@]})); then
      echo "::warning::The live list and main are the same again. Close pull request ${open[0]%% *}, if nobody needs it."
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
  gh auth setup-git
  if ((${#open[@]})); then
    read -r pr branch old <<<"${open[0]}"
    # Only the files that the bot writes: other news on main is no reason to replace it.
    # If main changed them since, the pull request is in conflict with main.
    if git diff --quiet "$old" HEAD -- package.json src/generated/tools.json &&
      git diff --quiet "$old...HEAD~1" -- package.json src/generated/tools.json; then
      echo "Pull request $pr has this list."
      gh pr edit "$pr" --body-file "$out/body.md"
      kept=$pr
    else
      printf '\nThis replaces #%s.\n' "$pr" >>"$out/body.md"
    fi
  fi
  if [[ ! $kept ]]; then
    git push -q origin "$new"
    if ! gh pr create --base main --head "$new" --title "Update Babia's tools ($version)" --body-file "$out/body.md"; then
      git push -q origin --delete "$new"
      return 1
    fi
  fi
  # Without its branch, GitHub closes an old pull request. The lease keeps the
  # branch, and so the pull request, if a person pushed to it since the checkout.
  for found in ${open[@]+"${open[@]}"}; do
    read -r pr branch old <<<"$found"
    if [[ $pr != "$kept" ]] && ! git push -q --force-with-lease="$branch:$old" origin --delete "$branch"; then
      echo "::warning::Pull request $pr is still open, because its branch changed."
    fi
  done
}

# On one line: "publish" switches the branch, and Bash reads a script as it goes.
"$@"; exit
