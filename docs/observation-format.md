# Observation-report ingestion contract

This document describes how a report from the
[canimcp probe](https://github.com/schalkneethling/canimcp-probe) becomes staged
observations in canimcp. The probe is a community-run collector that Schalk
Neethling operates; Blues does not run it.

It is implemented by
[`scripts/ingest-observations.ts`](../scripts/ingest-observations.ts). The rules
were agreed in [#32](https://github.com/blues/canimcp/issues/32).

> The ingester writes only to `data/observations/`. It never changes
> `data/clients/`, and the site does not show staged observations yet.
> [CONTRIBUTING.md](../CONTRIBUTING.md#observed-cells) has the rules for
> promoting one to a client's record.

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

A report replaces the whole tree, so always ingest the newest one: the ingester
does not compare dates. A client that the report no longer mentions loses its
file. If a client's observations did not change, its file is left as it is,
with the earlier `report_url`, which still resolves to a report that holds them.

## 5. Running the ingester

```bash
npx tsx scripts/ingest-observations.ts path/to/2026-12-21.json \
  https://github.com/schalkneethling/canimcp-probe/blob/<commit>/reports/2026-12-21.json
```

The second argument has to be the permalink of the same report, pinned to a full
commit hash, because it becomes the `source` of a promoted cell.

`tests/fixtures/golden-observation-report.json` is a test fixture. Do not ingest
it into `data/observations`.
