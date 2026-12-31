# babia

[![npm](https://img.shields.io/npm/v/@shinypebbletech/babia)](https://www.npmjs.com/package/@shinypebbletech/babia)
[![CI](https://github.com/shinypebble/babia-cli/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/shinypebble/babia-cli/actions/workflows/ci.yml?query=branch%3Amain)

The command line for [Babia](https://babia.app), the shared baby log. It is
made for scripts, imports, and AI agents that have a shell.

```sh
bun x --silent --bun @shinypebbletech/babia --help
```

It runs with [Bun](https://bun.sh), and it has no dependencies to install.
Nothing runs when it is installed. `bunx` is the same as `bun x`, and `--silent`
keeps Bun's own lines out of stderr. Without Bun, use
`npx --no-update-notifier --yes @shinypebbletech/babia` with Node 22.4 or later. After
`npm install -g @shinypebbletech/babia`, the command is `babia`.

`babia --version` prints the version. Bun looks for a new one once a day. To get it
now, run the command one time with `@shinypebbletech/babia@latest`. If you
installed it, install it again. [SKILL.md](SKILL.md) says how to pin a version.

## Set up

1. Make an API key at <https://babia.app/settings#api-keys>, under API keys, in
   your own browser. If an AI agent will use the key, paste it into the agent's
   secure form for secrets, never into the chat. [SKILL.md](SKILL.md) has the
   steps for the agent.
2. Give the key to the CLI in one of these ways. It reads them in this order:
   - the `BABIA_TOKEN` variable;
   - a file, with `--token-file <path>`;
   - the system's keychain: `pbpaste | bun x --silent --bun @shinypebbletech/babia auth login`. Only Bun
     can read the keychain, and Node cannot.
3. Run `bun x --silent --bun @shinypebbletech/babia auth status`.

A key can read, change, and delete the entries of your family. Keep it secret.
The CLI sends it only to `api.babia.app`. For a test, `BABIA_URL` can name
`babia.app` or a server on your own computer, and no other address.

## Use

The examples say `babia` for short. With no install, write
`bun x --silent --bun @shinypebbletech/babia` in its place.

```sh
babia baby list
babia nursing log --left-minutes 10 --right-minutes 5 --confirm
babia bottle log --amount 3 --unit oz --minutes-ago 20 --confirm
babia entry list --hours 24
babia entry list --start 2026-01-01 --all > entries.json
babia entry import --stdin --confirm < report.jsonl
babia entry import --from nara --baby Ada export.csv
babia entry import --from huckleberry --tz America/Chicago --baby Ada ada.csv
```

Each command is one tool of Babia's MCP server, and its flags come from the
schema of that tool. `babia <command> --help` lists them.

A write without `--confirm` saves nothing: it prints the change and exits with 4. If stdout is not a terminal, answers are JSON. Errors go to stderr.

`babia entry import --from` moves a log from BabyTime, Nara, or Huckleberry. It shows a plan
first, skips what Babia already has, and can undo the import. For any other app, write
one JSON entry on each line and use `--stdin`. [SKILL.md](SKILL.md#move-from-another-app)
has the steps.

For an AI agent, [SKILL.md](SKILL.md) is the guide. `babia agent` prints the
same text.

## Develop

```sh
bun install
bun run ci
```

`bun run generate` reads Babia's public tool list again and prints what changed.
If Babia has a new tool, add its command to `src/commands.ts`. Tests use made-up
data only.

`src/import` reads the exports of other apps. A new app needs one reader that gives
the entries in `src/import/types.ts`. The mapping, the plan, and the undo are the
same for all. Never change what a reader gives for a record that it already reads:
the key of an entry is made from it, and a second import finds the entry by its key.

### Release

1. The [Tools](.github/workflows/tools.yml) workflow compares the live tool list
   with the copy here every six hours. If they differ, it opens a pull request
   with the new list and a raised version, or
   replaces the one that is open, but not after a person pushed to it. For any other
   change, raise the version in `package.json` yourself. After 60 days with no
   activity in this repository, GitHub sends an email and stops the schedule. Turn
   it on again under Actions.
2. A person reads the pull request and merges it. If `SKILL.md` changed, the copy
   at <https://babia.app/cli.md> needs the same change after step 4.
3. The [Release](.github/workflows/release.yml) workflow sends the new version to
   npm's staging area. It uses npm's trusted publishing, so no npm token is stored.
4. An owner approves the version on npmjs.com, under Staged Packages. Only then can
   anybody install it.
5. The [GitHub release](.github/workflows/github-release.yml) workflow looks at npm
   once an hour, and makes the release and its tag here. Its notes list the merged
   pull requests, and you can edit them.

If step 3 fails, run the Release workflow by hand on `main`. Step 5 tries
again each hour, and its log says why it failed.
