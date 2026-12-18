# bubble-data-export

A small command line tool that reads the data of a Bubble® app through Bubble's official Data API, saves it as plain files, and turns it into SQL for SQLite or Cloudflare D1.

It does three things:

1. `export` reads each data type of your app and writes one NDJSON file per type (one JSON record per line).
2. `schema` writes `CREATE TABLE` SQL for those types.
3. `load` turns the exported records into `INSERT` statements in a `.sql` file. Optionally it writes them straight to a Cloudflare D1 database.

It only reads from your app. It sends nothing anywhere except to the Bubble app you name and, when you ask for it with `--apply`, to Cloudflare's API. There is no telemetry.

## Status

Version 0.1.0 has so far been tested only against simulated (mocked) Bubble Data API and Cloudflare D1 responses, not against a live app. Until it has been run on real apps:

- start with `--limit` on a small sample, and with `--test` to read your app's test database rather than the live one;
- load into a new or test D1 database first, and check the row counts before you rely on the result;
- treat these areas as unverified: paging through very large data types, Bubble's rate limits, option sets, and D1's size and statement limits.

Please report anything that goes wrong (see SECURITY.md for security issues).

## Requirements

- Node 22.18 or newer (it runs the TypeScript source directly).
- A Bubble app with the Data API switched on (Settings, API tab) and the data types you want exposed there.
- If the app's data is not public, a Data API token from the same settings page.

## Quick start

```sh
git clone https://github.com/Red-Center-Studio/bubble-data-export.git
cd bubble-data-export
npm ci

# 1. Try it on your own app: a small sample of every exposed type
node src/cli.ts export --app https://yourapp.bubbleapps.io --limit 20

# 2. See the tables it would create
node src/cli.ts schema --dir out

# 3. Write the INSERT statements to out/load.sql
node src/cli.ts load --dir out --create-tables
```

Your app might use a custom domain; use the address the app is served from.

If the data needs a token, put it in an environment variable, never in the command:

```sh
export BUBBLE_API_TOKEN=...   # PowerShell: $env:BUBBLE_API_TOKEN = "..."
```

To load the file into a local SQLite database or a D1 database with Wrangler:

```sh
sqlite3 app.db < out/load.sql
npx wrangler d1 execute <your-database> --remote --file out/load.sql
```

When the sample looks right, run the export again without `--limit` to get everything.

## Commands

### export

```
node src/cli.ts export --app <address> [--types booking,customer] [--out out] [--limit N] [--test]
```

Reads every data type the app exposes (or only `--types`) and writes `<type>.ndjson` into the output folder, plus `_schema.json`, the table layout worked out from the records. `--limit N` stops after N records per type. `--test` reads the app's test database instead of the live one. A type the Data API does not expose is reported and skipped.

### schema

```
node src/cli.ts schema [--dir out | --from schema.json | --app <address> [--sample N]] [--types a,b] [--out tables.sql]
```

Prints (or writes) `CREATE TABLE IF NOT EXISTS` statements for SQLite and D1. The source of the layout is one of:

- `--dir`: the folder written by `export` (uses its `_schema.json`).
- `--app`: reads a small sample of records per type from the app and works the fields out from them.
- `--from`: a JSON file, either this tool's own `_schema.json` format or a type catalog (`{ "types": [...], "optionSets": [...] }`) if you have one.

How fields map: text to `TEXT`, numbers to `REAL`, yes/no to `INTEGER` (0 or 1), dates to ISO 8601 `TEXT`, geographic addresses to address, latitude and longitude columns, references to a `<field>_id` column holding the other record's id, lists to a JSON `TEXT` column, files and images to a `<field>_url` column. Reserved SQL words are renamed (a type called `order` becomes `orders`).

### load

```
node src/cli.ts load --dir out [--types a,b] [--out file.sql] [--create-tables]
node src/cli.ts load --dir out --d1                # dry run, changes nothing
node src/cli.ts load --dir out --d1 --apply        # writes to D1
```

Writes `INSERT OR REPLACE` statements keyed on the Bubble `_id`, which is the `id` column of every table. `--create-tables` puts the `CREATE TABLE IF NOT EXISTS` statements first, so the file runs against an empty database.

## Environment variables

| Variable | Used by | Purpose |
|---|---|---|
| `BUBBLE_API_TOKEN` | export, schema --app | Optional. The Data API token. |
| `CLOUDFLARE_API_TOKEN` | load --d1 --apply | A token with Account, D1, Edit permission. |
| `CLOUDFLARE_ACCOUNT_ID` | load --d1 --apply | Your Cloudflare account id. |
| `D1_DATABASE_ID` | load --d1 --apply | The D1 database to write to. |

Tokens are read only from the environment. There is no option to pass one on the command line, they are never printed, and they are removed from any error text.

## Safety

- **Read only on Bubble.** Only `GET` requests, to the app you name. Redirects are not followed, so the token only goes where you pointed it.
- **Dry run by default.** `load --d1` without `--apply` prints the tables and row counts it would write and sends nothing. Even the Cloudflare variables are not needed for that.
- **Safe to repeat.** Writes are `INSERT OR REPLACE` keyed on the record id, and tables are `CREATE TABLE IF NOT EXISTS`. Running a load twice leaves the same data. The tool never issues `DROP` or `DELETE`, and the tables have no foreign keys or cascades, so a replace cannot remove anything else.
- **Polite to the app.** Requests that get a 429 or a 5xx answer are retried with growing pauses, honouring `Retry-After`.
- **Quick tries.** `--limit N` caps the records per type.

Note that a list that gets shorter in Bubble leaves nothing to clean up here: lists are stored inside the record's own row, and the row is replaced as a whole.

## What it does not do

This tool moves data records only. It does not copy:

- pages, elements, styles or reusable elements
- workflows, backend workflows or scheduled jobs
- privacy rules and roles (it reads what the Data API returns for your token)
- the files themselves: file and image fields keep the address of the file in Bubble, nothing is downloaded
- user passwords (Bubble does not provide them), plugin settings or API connector setups

Field types are worked out from the records, so a field that is empty in every record becomes plain text, and option sets appear as text values unless you supply a type catalog.

## Development

```sh
npm ci
npm run check      # tsc --noEmit and vitest
```

Tests use only made-up data ("Sample Bookings") and a mocked `fetch`. Nothing in the test suite touches the network.

## License

MIT. Bubble® is a registered trademark of Bubble Group, Inc. This project is independent and not affiliated with or endorsed by Bubble.

Want the whole app moved, pages and workflows included? Red Center Studio has a free migration kit: https://redcenterstudio.com/app-mover/free-kit/
