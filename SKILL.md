---
name: babia-cli
description: Log and read a family's baby care in Babia from a shell with the `babia` command - nursing feeds, bottles, diapers, naps, medicine, solid foods, weights, and notes. Use it when a parent asks to log or look up something in Babia and the Babia connector has no tool for it, or for a script, a report, or an import.
---

# Babia from the command line

`babia` changes the log that both parents see on their phones. Log only what
the parent said. Never guess minutes, amounts, or times.

## Run it

Run it with no install:

```sh
bun x --silent --bun @shinypebbletech/babia <command>
```

This works also where the `bunx` program is missing. Without Bun, use
`npx --no-update-notifier --yes @shinypebbletech/babia <command>` with Node 22.4
or later. Keep the quiet flags, because without them Bun and npm add their own
lines to stderr, and the errors there are no longer JSON.

The commands below say `babia` for short, so write
`bun x --silent --bun @shinypebbletech/babia` in its place.

## The version

- `babia --version` prints the version that you run.
- Bun looks for a new version once a day. To get it now, run
  `bun x --silent --bun @shinypebbletech/babia@latest --version` one time. The
  plain command then runs that version too. Do this also if the CLI does not know
  a command or a flag that is in this guide.
- Do not write `@latest` in each command. Bun then asks the npm registry every
  time, which is slower, and many commands at once wait for each other.
- The package is one file. It has no dependencies, and nothing runs when it is
  installed. To make sure of the second for later versions too, add
  `--ignore-scripts` after `bun x`.
- For a job that runs with nobody watching, pin a version that you know:
  `@shinypebbletech/babia@<version>`. Add the version to a printed `confirm`
  command too. A pinned command gets no fixes until you change the number.
- To skip versions that are very new, add `--minimum-release-age 259200` after
  `bun x`. Bun then takes the newest version that is three days old or more. If
  there is none, it stops with exit code 1.

## The key

The CLI reads the parent's API key from `BABIA_TOKEN`, then from the file in
`--token-file`. If you already hold a key for `api.babia.app`, start at step 3.

1. Ask the parent to open <https://babia.app/settings#api-keys> in their own
   browser, make a key under API keys, and copy it. Suggest a name that says
   where the key is, such as "Muse". Babia shows the key only once.
2. Give the parent your secure form for secrets, in the same message. The host is
   `api.babia.app`, not `babia.app`. The key goes in the header
   `Authorization: Bearer <key>`. The parent pastes the key into that form, and
   never into the chat.
3. Set `BABIA_TOKEN` to the key from your storage, and run `babia auth status`. A
   stand-in that your storage swaps for the key works too. If the key is in a
   file, unset `BABIA_TOKEN`, because the CLI reads that first, and run
   `babia auth status --token-file <path>`. Then add `--token-file <path>` to each
   command that reads or changes the log.
4. Run `babia baby list` before you read or log anything else. If you also have a
   Babia connector, compare the two lists first, because the key can belong to
   another account. If they differ, stop and tell the parent, and do not show what
   the key's account holds. If they agree, or if you have no connector, show the
   parent the babies and ask if they are correct.

Do not open that page in a browser of your own, and do not sign in to Babia for
the parent. A key that you make there often cannot reach your secure storage, and
Babia does not show it again. If you have no secure form, ask the parent to set
`BABIA_TOKEN` or to save the key in a file on the computer where you run.

- Never print the key, repeat it in the chat, or put it in a command line, a
  note, or a log.
- `babia auth status` tells you if the key works.
- To take away your access, the parent revokes the key in Settings. Removing a
  connector does not revoke a key.

## Log a nursing feed

```sh
babia nursing log --left-minutes 10 --right-minutes 5 --confirm
```

- Every flag is optional, but `--baby` is needed if the family has two or more
  babies. `babia baby list` has the names and the time zone.
- With no time, the feed ended now.
- `--at` and `--minutes-ago` say when the feed started, not when it ended. "She
  nursed at 3 pm for 20 minutes" is `--at 2026-01-05T15:00:00-06:00`, with the
  UTC offset of the family's time zone.
- If the parent gives one total and no sides, do not split it. Put their words
  in `--text`, for example `--text "20 minutes"`, and add `--last-side left` if
  they said where the feed ended.
- If a nursing timer runs in the app, a feed that reaches into its time
  finishes it. So does a feed with no minutes that began up to 10 minutes
  before it. For an earlier feed, look with `babia entry list` first. If a
  timer runs, ask the parent for the minutes, so that Babia saves the feed as
  its own entry.
- Milk from a bottle, breast milk too, is `babia bottle log`.

## Other commands

`babia --help` lists every command, and `babia <command> --help` lists its
flags. A list, such as the foods of a meal, needs `--input` with JSON.

```sh
babia entry list --hours 24
babia bottle log --amount 3 --unit oz --minutes-ago 20 --confirm
babia food log --input '{"foods":[{"name":"avocado"}]}' --confirm
babia entry edit --entry-id <id> --left-minutes 12 --confirm
babia entry delete --entry-id <id> --confirm
```

## Read a long time

```sh
babia entry list --start 2026-01-01 --all > entries.json
```

- `entry list` gives the newest 200 entries at most. A range that reaches now also
  has each nap and nursing feed in progress, even one that began before the range.
  If `data` has `"more": true`, there are older entries: do not call the list the
  whole history.
- `--all` gets every entry of the range and ends with `"more": false`. It asks
  Babia at least once for each 200 entries. If one of those calls fails, it prints an
  error and no entries, so what it prints is complete.
  The file is then empty, so look at the exit code before you use it.
- Use `--all`, and do not move `--end` yourself. A time in `--end` is not part of
  the range, so you can lose an entry that has the same time as another one.
- Each answer has `data`, and `text` with the same in words, which is about a
  quarter of a long list. To read less, add `--data-only` to a command that
  changes nothing. Only `text` says who logged or changed an entry, so keep it for
  that question. `--all` never has it.

## Many entries at once

`babia entry import --stdin` reads JSONL, one entry on each line. `babia schema
entry import` has the fields.

```sh
babia entry import --stdin --confirm <<'JSONL'
{"type":"bottle","amount":3,"unit":"oz","at":"2026-01-05T09:10:00-06:00","idempotency_key":"daycare-2026-01-05-1"}
{"type":"nursing","left_minutes":10,"at":"2026-01-05T12:00:00-06:00","idempotency_key":"daycare-2026-01-05-2"}
JSONL
```

- Use `at`, not `minutes_ago`, and give each entry its own `idempotency_key`.
  Then you can send the same lines again, and nothing is saved twice.
- It saves 20 entries at a time. If a later batch fails, the error has
  `savedLines`, `failedLines`, and `notSentLines`.

## Move from another app

The CLI reads the exports of BabyTime, Nara, and Huckleberry itself. Do not turn them into
JSONL yourself.

1. Ask the parent for the export, as a file in your chat or in a folder that you
   can read. Nara gives one CSV file. BabyTime gives a zip or a txt file for each
   month. Huckleberry gives one CSV file for each child, and the file does not name
   the child. BabyTime and Huckleberry do not say the time zone. Ask the parent where
   they logged, and whose file it is.
2. Read the plan. This saves nothing:

   ```sh
   babia entry import --from nara --baby Ada export.csv
   babia entry import --from babytime --tz Asia/Seoul --baby Ada activity_Ada_202609.zip activity_Ada_202610.zip
   babia entry import --from huckleberry --tz America/Chicago --baby Ada ada.csv
   ```

3. Show the parent the plan in your own words: how many entries of each type, the
   dates, `notMoved`, `unread`, `differs`, and each of the `warnings`. Wait for their
   yes.
4. Run the command in `confirm`. The plan is made again, so what it saves can
   differ from what you showed if somebody logged something since then.
5. Ask the parent to look at some days in the app. If they want it all gone, run the
   command in `undo`. It shows what it deletes, and its `confirm` deletes it.
6. When the parent is happy, delete the export and the file in `undoList`. Both hold
   the family's private data. Without that file, nobody can undo the import.

- An entry of the same kind that Babia already has at the same minute is skipped. If
  its details differ, the import names it in `differs` and does not change it.
- If the command stops, run the same command again in the same folder. It goes on
  from there, and saves nothing twice. This holds for exit code 7 too.
- After a call with no answer, an entry can be the import's or a parent's own. The
  output names such an entry in `unsure`, and an undo leaves it. Show the parent those
  entries. If they want them gone, use `entry delete-many` with each `entryId`.
- The reader never guesses. At a line of BabyTime or Nara that it does not know, it
  stops, names the file and the line, and sends nothing. A line of Huckleberry that it
  does not know stays out, and `unread` names it.
- A breastfeeding is a nursing feed only if the export says which side had the
  minutes. If it does not, the feed becomes a note with the words of the export.

For any other app, read the export yourself and use `babia entry import --stdin`.
Send `at` with the offset of the place where the parent logged, and make each
`idempotency_key` from the record itself: the baby, the time, and the type. Without the
baby, two entries of twins at the same minute get one key, and Babia refuses the
batch. If one baby has two such records at one minute, add a number. A key has 1 to 128
characters: plain letters, digits, and `. _ : -`. Write a name in it without spaces and
accents:

```sh
babia entry import --stdin <<'JSONL'
{"type":"diaper","kind":"wet","baby":"Ada","at":"2026-01-05T09:10:00-06:00","idempotency_key":"otherapp-ada-2026-01-05T09:10-diaper"}
JSONL
```

That way has no plan and no undo. Before you send the lines, read what Babia has in
that time with `entry list --all`, and leave out each event that is there already. Keep the `id` of each
saved entry in a private file, because `entry delete-many` needs them.

## Confirm

A write without `--confirm` saves nothing. It prints the change with the exact
command that saves it, and exits with 4. If the parent already told you exactly
what to log, use `--confirm` at once. In every other case, show the parent the
change, and wait for their yes before you confirm it:

- entries that you read from a report or from the export of another app;
- an edit;
- each `entry delete` and `entry delete-many`. Say what the entries are, because ids
  alone tell the parent nothing;
- each `feedback send`, which sends the parent's words, name, and email to the
  people who make Babia.

If the change came through `--stdin`, send the same lines again with
`--confirm`. The printed command does not hold them.

After a write, tell the parent what was saved, in the words of `text`. If a
message names a tool such as `edit_entry`, `babia schema` has the command for
it.

## Limits

One key can make 500 calls a day. It can also make 60 calls with no full minute
between them. That count starts again only after a minute with no call, so one call
every 30 seconds reaches it too.

- Each command that asks Babia is one call, also `auth status` and a call that
  fails. `entry import` makes one for each 20 entries, and `entry list --all` at
  least one for each 200. `entry import --from` reads Babia first with three calls or more, also without
  `--confirm`, and `calls` in its plan counts only the calls that save. Help,
  `schema`, `agent`, and every other write without `--confirm` make none.
- Keep the answer of `baby list`. Read all babies with one `entry list`, whose
  `alerts` are those of `alert list`. Do not ask in a loop. For many entries, use
  `entry import`.
- Exit code 6 with the `code` `rate_limited`: that call saved nothing. Tell the
  parent that the entry is late and not lost. Wait `retryAfter` seconds, and do
  not try before that, because each try uses one of the 500. Then send the command
  one more time, with these changes:
  - Add the minutes that you waited to `--minutes-ago` and to `--ended-minutes-ago`.
    An entry with no time is saved about a minute late, and that is fine.
  - Before an `entry edit` with `newest` in its `--input`, make sure that the newest
    entry is still the same, because the other parent can log one while you wait.
  - If an import stopped, a part of it can be saved. Send only the lines in
    `failedLines` and `notSentLines`.
- Exit code 6 with the `code` `daily_quota`: tell the parent, because the wait can
  be hours. `retryAfter` says how long. If you send a new entry later, add its
  time with `--at`. For a nursing feed, that is the start, so ask the parent.
- `entry import` and `entry list --all` wait for the minute by themselves.

## When it fails

Answers are JSON on stdout. Errors are JSON on stderr, with a `remediation`. In
a terminal, both are plain text: add `--json` to get JSON there. If Bun or npm
cannot get the package, stderr has their own words, and the exit code is 1.

| Exit code | Meaning                         | What to do                                             |
| --------- | ------------------------------- | ------------------------------------------------------ |
| 1         | The CLI did not start, or broke | Read stderr. It can be plain text.                     |
| 2         | Wrong command, flag, or input   | Correct it. Nothing was sent.                          |
| 3         | No key, or Babia refused it     | Ask the parent to put a new key in the secure storage. |
| 4         | A write without `--confirm`     | See "Confirm" above.                                   |
| 5         | Babia refused the change        | Read `message`, and ask the parent if you need to.     |
| 6         | Too many calls with this key    | See "Limits" above.                                    |
| 7         | No answer. A write may be saved | See below.                                             |

After exit code 7, look for the entry before you send it again. `babia entry
list` shows the last 24 hours, so give it the time of an older entry (see its
`--help`). A line of a batch with an `idempotency_key` is safe to send again.
The list does not show feedback. If `feedback send` gets no answer, tell the
parent, and send it again only if they say so.
