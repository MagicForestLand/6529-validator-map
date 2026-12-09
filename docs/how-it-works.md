# How the map works

The 6529 Validator Map turns an aggregate validator roster into a stable,
privacy-preserving world view. It is designed to show network shape and useful
work without pretending to know a machine's street-level location or physical
uptime.

## Source hierarchy

The connected 6529 validator is authoritative for the current roster, TDH and
locally observed consensus work. The exporter reads only its public, read-only
localhost endpoints and writes a static aggregate JSON document.

Optional history is deliberately subordinate:

1. Local validator history defines the expected day and machine total.
2. The optional [Casa NUA public archive](https://github.com/Casa-NUA/6529-network-data)
   may supply historical self-reported geography, but a day is accepted only
   when its machine total exactly matches the local record.
3. 6529LFG was used as a research fallback while reconstructing a small number
   of days in the bundled demonstration snapshot. The standalone exporter does
   not call it.

External data never overrides the live roster. If a source is absent or fails
validation, the map remains live and marks the missing historical detail as
unavailable.

## Hex geometry and placement

The background is one deterministic hexagonal lattice. It is generated from
[Natural Earth](https://www.naturalearthdata.com/) 1:50m country polygons and
populated places, then checked into the repository as compact geometry. Every
mode uses this same master set of coordinates.

Placement follows the precision of the public roster:

- **Country declared:** cells come from that country's polygon and grow from
  Natural Earth's label point. The map communicates the country, not a city.
- **Continent only:** cells are drawn from a separate deterministic pool around
  real populated places. Population support and interleaving prevent machines
  from accumulating over empty land or inside a single country.
- **Location not declared:** cells use a deterministic sample of open-ocean
  hexes weighted by the World Bank/IMF commercial shipping-density raster. This
  creates a legible neutral pool; it is not an inferred machine location.

No IP geolocation is performed. Country, continent and unknown are the only
geographic claims preserved by the public payload.

One machine occupies one cell while a region has free cells. If a region has
more machines than available cells, the remaining density is distributed
across the same cells and encoded by the validator legend: `1`, `2–4`, `5–9`
and `10+`.

## Stable history

The component first builds a canonical layout from the latest roster. Each
machine unit receives a deterministic reveal order. A historical day selects a
prefix of that order, so moving the date slider switches cells off and on but
never makes dots wander around the map.

Each timeline day declares its coverage:

- `exact`: retained public geography reconciles exactly with the local count;
- `partial`: the count is known, but some historical geography was not retained;
- `none`: no usable roster breakdown exists for that day.

Unknown historical geography remains unknown. The UI never backfills it from a
machine's current location.

## Views and calculations

### Validators

The default view shows the number and density of validator machines using the
placement rules above. The highlighted validator name comes from
`VALIDATOR_MAP_LABEL` in the exporter or the host's `validatorLabel` option; its
cell comes from the connected validator's own public roster entry.

### TDH

Each active cell represents an individual machine's validating TDH. Colour is
calculated on a logarithmic scale between the smallest and largest observed
values. This is an observed-range comparison, not a zero-to-maximum gauge, so
differences remain visible when all nodes have substantial TDH.

Historical TDH is shown only when exact archived per-machine weights exist for
the selected roster day.

### Participation

Participation asks whether locally retained chain evidence shows a vote or
block proposal from a machine in a rolling 15-minute window. The exporter
samples those windows every 120 seconds and reports:

```text
participation = positive sampled windows / eligible sampled windows
```

At least 30 samples are required before a percentage is published. This is a
measure of observed consensus work from the connected validator's view. It is
not a ping, IP reachability test or claim of physical server uptime.

### Signing

Signing reliability reports:

```text
signing = completed eligible days signed / completed eligible days
```

The unfinished current day is excluded. Historical per-machine colour is shown
only for verified retained snapshots; when only an aggregate signing
certificate survives, the summary is shown without inventing a cell-level
breakdown.

### Colour normalization

TDH, participation and signing gradients are normalized to their displayed
observed range. The legend always exposes the current minimum and maximum.
Grey means that the required measurement is not available for that machine or
historical day; it does not mean zero.

## Public payload and privacy

The schema permits aggregate country/continent totals, anonymous per-machine
weights and anonymous performance readings. It rejects or omits:

- wallets and authentication material;
- IP addresses and hostnames;
- validator key or machine identifiers;
- metro, state and street-level details;
- validator configuration, databases and raw logs.

The JSON contract is versioned in
[`schema/network-map-v1.schema.json`](../schema/network-map-v1.schema.json), and
the browser validates the payload before rendering it. Responses are rejected
when they are stale, malformed or internally inconsistent.

## Reproducibility and attribution

The demo uses a dated sanitized fixture, not a live validator. Its provenance
record pins the checksum, totals, date and contributing sources. Geometry input
hashes are pinned in the build script. CI checks the schema, provenance,
privacy invariants, release contents and browser behavior.

See [Data sources and related projects](../README.md#data-sources-and-related-projects)
and [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) for links, licenses and
attribution.
