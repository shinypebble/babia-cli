# babia

The command line for [Babia](https://babia.app), the shared baby log. It is
made for scripts, imports, and AI agents that have a shell.

```sh
npx --yes babia --help
```

It runs with Node 22.4 or later, or with Bun (`bunx --bun babia`), and it has no
dependencies to install.

## Set up

1. Make an API key in the Babia app, under Settings, Account, API keys. Babia
   opens keys to parents a few at a time, so you may not see that section yet.
2. Give the key to the CLI in one of these ways. It reads them in this order:
   - the `BABIA_TOKEN` variable;
   - a file, with `--token-file <path>`;
   - the system's keychain: `pbpaste | bunx --bun babia auth login`. Then run
     every command with `bunx --bun babia`, because Node cannot read the
     keychain.
3. Run `npx --yes babia auth status`, or `bunx --bun babia auth status` for a
   key in the keychain.

A key can read, change, and delete the entries of your family. Keep it secret.
The CLI sends it only to `api.babia.app`. For a test, `BABIA_URL` can name
`babia.app` or a server on your own computer, and no other address.

## Use

```sh
babia baby list
babia nursing log --left-minutes 10 --right-minutes 5 --confirm
babia bottle log --amount 3 --unit oz --minutes-ago 20 --confirm
babia entry list --hours 24
babia entry log --stdin --confirm < report.jsonl
```

Each command is one tool of Babia's MCP server, and its flags come from the
schema of that tool. `babia <command> --help` lists them.

A write without `--confirm` sends nothing: it prints the change and exits with 4. If stdout is not a terminal, answers are JSON. Errors go to stderr.

For an AI agent, [SKILL.md](SKILL.md) is the guide. `babia agent` prints the
same text.

## Develop

```sh
bun install
bun run ci
```

`bun run generate` reads Babia's public tool list again. If Babia has a new
tool, add its command to `src/commands.ts`. Tests use made-up data only.
