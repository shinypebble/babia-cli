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
bun x --bun @shinypebbletech/babia <command>
```

This works also where the `bunx` program is missing. Without Bun, use
`npx --yes @shinypebbletech/babia <command>` with Node 22.4 or later.

The npm package is `@shinypebbletech/babia`. The commands below say `babia` for
short, so write `bun x --bun @shinypebbletech/babia` in its place.

## The key

The CLI reads the parent's API key from `BABIA_TOKEN`, then from the file in
`--token-file`. If you already hold a key for `api.babia.app`, start at step 3.

1. Ask the parent to open <https://babia.app/settings#account> in their own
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

## Confirm

A write without `--confirm` sends nothing. It prints the change with the exact
command that saves it, and exits with 4. If the parent already told you exactly
what to log, use `--confirm` at once. In every other case, show the parent the
change, and wait for their yes before you confirm it:

- entries that you read from a report;
- an edit;
- each `entry delete`;
- each `feedback send`, which sends the parent's words, name, and email to the
  people who make Babia.

If the change came through `--stdin`, send the same lines again with
`--confirm`. The printed command does not hold them.

After a write, tell the parent what was saved, in the words of `text`. If a
message names a tool such as `edit_entry`, `babia schema` has the command for
it.

## When it fails

Answers are JSON on stdout. Errors are JSON on stderr, with a `remediation`. In
a terminal, both are plain text: add `--json` to get JSON there.

| Exit code | Meaning                         | What to do                                             |
| --------- | ------------------------------- | ------------------------------------------------------ |
| 2         | Wrong command, flag, or input   | Correct it. Nothing was sent.                          |
| 3         | No key, or Babia refused it     | Ask the parent to put a new key in the secure storage. |
| 4         | A write without `--confirm`     | See "Confirm" above.                                   |
| 5         | Babia refused the change        | Read `message`, and ask the parent if you need to.     |
| 6         | Too many calls with this key    | Wait for `retryAfter` seconds.                         |
| 7         | No answer. A write may be saved | See below.                                             |

After exit code 7, look for the entry before you send it again. `babia entry
list` shows the last 24 hours, so give it the time of an older entry (see its
`--help`). A line of a batch with an `idempotency_key` is safe to send again.
The list does not show feedback. If `feedback send` gets no answer, tell the
parent, and send it again only if they say so.
