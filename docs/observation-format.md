# Observation-report ingestion contract

This document describes how a report from the
[canimcp probe](https://github.com/schalkneethling/canimcp-probe) becomes staged
observations in canimcp, and how those reach a client's record. The probe is a community-run collector that Schalk
Neethling operates; Blues does not run it.

It is implemented by
[`scripts/ingest-observations.ts`](../scripts/ingest-observations.ts). The rules
were agreed in [#32](https://github.com/blues/canimcp/issues/32).

The site shows both. A promoted observation is a `yes` cell like any other. A
staged one does not change the cell's status: while the cell is `unknown`, the
site gives it a dashed outline and lists the evidence under "Observed, not
corroborated". `matrix.json` holds the staged entries in `observed`, by client
and feature.

## 1. Input

The input is a report file from the probe's
[`reports/`](https://github.com/schalkneethling/canimcp-probe/tree/main/reports)
directory. [`schema/observation-report.v1.json`](../schema/observation-report.v1.json)
is a copy of the probe's schema, and every report is validated against it. A
report with another `report_version` is refused before any file is touched.

A report lists **shapes**. A shape is what one version of a client declared at
one protocol revision, with counts of the requests and of the distinct reporter
labels that sent it.

## 2. Mapping

Each row that applies to a shape gives one entry, and every entry means `yes`.
An observation never says that a client lacks a feature.

| What the probe saw                                     | Feature                     | Evidence kind         |
| ------------------------------------------------------ | --------------------------- | --------------------- |
| Modern era: the revision is in each request's `_meta`   | `core.stateless`            | `request_format`      |
| Called `server/discover`                                | `core.discovery`            | `called_method`       |
| Sent its requests as HTTP POST                          | `transport.streamable_http` | `request_format`      |
| Called `tools/call`                                     | `tools.call`                | `called_method`       |
| Called `tools/list`                                     | `tools.list`                | `called_method`       |
| Declared `sampling`                                     | `sampling.createMessage`    | `declared_capability` |
| Declared `sampling.tools`                               | `sampling.tools`            | `declared_capability` |
| Declared `roots`                                        | `roots.list`                | `declared_capability` |
| Declared `elicitation`, empty or with `form`            | `elicitation.create`        | `declared_capability` |
| Declared `elicitation.url`                              | `elicitation.url`           | `declared_capability` |

The evidence kind separates a claim from behavior. A `declared_capability` is
what the client says it supports. A `called_method` and a `request_format` are
what it did.

An `elicitation` object with `_withheld: true` was not empty: the probe left out
a key that only one reporter sent. It counts as form mode only if `form` is
there too.

These have no row:

- **`logging.message` and `subscriptions.listen`:** the probe sends no log
  messages or notifications, so it cannot see whether a client handles them.
- **`tasks.*` and `skills.*`:** declaring the extension does not say which of
  its features a client supports.
- **`transport.sse`:** a GET request shows an attempt, not support.
- **Capabilities over 8 KiB:** the report holds only their top-level key names.

## 3. Client matching

A shape's name is matched as in
[the conformance ingester](conformance-format.md#4-client-matching), aliases
included. Two names get special treatment:

- **`<name> (via mcp-remote <version>)`:** `mcp-remote` connects on behalf of
  another client and adds this suffix. It is removed, and the rest is matched as
  usual. The client's own capabilities and calls are forwarded, but the
  connection is `mcp-remote`'s, so `core.stateless`, `core.discovery` and
  `transport.streamable_http` are not staged for such a shape.
- **`mcp-remote-fallback-test`:** a connectivity check that `mcp-remote` makes.
  It is ignored.

A shape that matches no client, or has no published name, is listed in the
output and skipped.

## 4. Output

One file per client, `data/observations/<client-id>.yaml`, validated against
[`schema/client-observations.schema.json`](../schema/client-observations.schema.json):

```yaml
client_id: claude-code
report_url: https://github.com/schalkneethling/canimcp-probe/blob/<commit>/reports/2026-12-21.json
observations:
  - feature_id: tools.call
    evidence:
      kind: called_method
      name: tools/call
    shape_id: 0cb0ee099c0fde78
    clientInfo_name: claude-code # as the client sent it
    version: 2.1.333 # null when not sent or withheld
    protocol_revision: 2025-11-25
    reporters: 1
    requests: 1
    first_seen: 2026-12-14
    last_seen: 2026-12-16
```

For a `called_method`, `reporters` and `requests` count that method. For the
other kinds they count the whole shape. `reporters` is the number that the
two-reporter rule reads. `first_seen` and `last_seen` are always the shape's.

A report replaces the whole tree, so the ingester refuses one with no shapes,
and one older than the newest report that a staging file names. A report that only
removed files left no date behind, so check the date when you ingest an old report
by hand. A client that the report no longer mentions loses its file. If a client's observations did not change, its file is left as it is,
with the earlier `report_url`, which still resolves to a report that holds them.

The build validates every file here too. It fails if a file's client is not in
`data/clients/`, so delete the file along with the client.

It also fails if a file names a feature id that is not in `data/features.yaml`.
After you rename or remove a feature id, update or remove its row in `MAPPING`
in [`scripts/ingest-observations.ts`](../scripts/ingest-observations.ts), if it
has one. Otherwise the ingester fails too. Then delete the file or ingest a
report again.

## 5. Promotion

After staging, [`lib/promote-observations.ts`](../lib/promote-observations.ts)
decides what to write to `data/clients/`.
[CONTRIBUTING.md](../CONTRIBUTING.md#observed-cells) has the rules. In short:

| Existing cell                                         | Two reporters in one shape, or approved | Neither        |
| ----------------------------------------------------- | --------------------------------------- | -------------- |
| None, or `unknown` that no person or test run set     | Written                                 | Flagged        |
| `apify`, `yes`                                        | Replaced                                | Left as it is  |
| `observed`, `yes`                                     | Updated                                 | Left as it is  |
| `manual`, `submission`, `conformance` or none, `yes`  | Left as it is                           | Left as it is  |
| Anything else                                         | Flagged                                 | Flagged        |

A flag is a `[review needed]` line in the output. It names the client, the
feature, the counts and the existing cell.

A promoted cell looks like this:

```yaml
roots.list:
  status: yes
  provenance: observed
  source: https://github.com/schalkneethling/canimcp-probe/blob/<commit>/reports/2026-12-21.json
  last_verified: 2026-12-16
  version_tested: 2.1.333
  notes: "Declared capability: roots. 2 reporters."
```

- **`last_verified`** is the last day that the evidence was seen, not the date of
  the report.
- **`version_tested`** lists the versions in the shapes that passed. Cursor sends
  `1.0.0` in every release, so its version is left out. So is text that does not
  look like a version.
- **`notes`** has the reporter count of the shape with the most reporters, and says
  if other shapes passed too. Their counts are not added up, because two shapes
  can share a reporter. The request counts are only in the staging file, so that
  more requests alone do not change the cell.
- **`source`** changes only when something else in the cell does.

An observed cell is not replaced with older evidence, so ingesting an old report
again does not turn it back.

A client's `protocolVersion` passes the same gate and only moves forward. A
revision newer than the `spec_version` in `data/features.yaml` always needs an
approval, because the probe accepts any date. What a client sent through
`mcp-remote` does not count for it, because `mcp-remote` made that connection.

The rest of the client file, comments included, stays as it was. A comment inside
a cell that is replaced is lost.

## 6. Workflow

[`.github/workflows/ingest-observations.yml`](../.github/workflows/ingest-observations.yml)
ingests a report, runs the build, and opens a pull request labeled
**`data:observed`** on the branch `ingest/observations-<run id>`. It never merges
one. A person can make two reporter labels, so a maintainer's review is the real
gate. There are two ways to start it:

- **Every Wednesday** it takes the newest report on the probe's `main` branch.
- **By hand**, from the Actions tab or with the command below, it takes the
  report whose permalink a maintainer gives. This needs write access to the
  repository.

```bash
gh workflow run ingest-observations.yml \
  -f report_url=https://github.com/schalkneethling/canimcp-probe/blob/<commit>/reports/2026-12-28.json
```

[`scripts/find-observation-report.ts`](../scripts/find-observation-report.ts)
checks the permalink before it fetches anything: it has to be a dated report in
the probe's repository, pinned to a full commit hash. The commit also has to be on
the probe's `main` branch, because GitHub serves the commits of forks and unmerged
branches under the same address.

No pull request opens when the report changes no file. A scheduled run also stops
if one of the 100 newest pull requests has the label and names the same report, so
a report whose pull request you closed is not offered again. Start the workflow by
hand to ingest it anyway.

A `[review needed]` line is in the run's log, which the pull request links to. The
workflow has no input for an approval, so use `--promote` as in the next section.

The run fails, and opens no pull request, if the report has evidence for a feature
id that `MAPPING` still names but `data/features.yaml` no longer has. Section 4 says
what to update.

## 7. Running the ingester by hand

```bash
npx tsx scripts/ingest-observations.ts path/to/2026-12-21.json \
  https://github.com/schalkneethling/canimcp-probe/blob/<commit>/reports/2026-12-21.json
```

The second argument has to be the permalink of the same report, pinned to a full
commit hash, because it becomes the `source` of a promoted cell.

To approve something that only one reporter sent, a maintainer adds `--promote`
with the client id and the feature id, or the protocol revision, as often as
needed:

```bash
  --promote mcp-inspector:tools.call --promote cursor-vscode:protocolVersion=2025-11-25
```

An approval stands in for the second reporter, and the cell's `notes` say so. It
does not override a cell that a person or a conformance run wrote, and a
`[review needed]` line says when it changed nothing; edit the client file for
that. An approval for something the report does not have fails before anything is
written.

`tests/fixtures/golden-observation-report.json` is a test fixture. Do not ingest
it: it writes to both `data/observations` and `data/clients`.
