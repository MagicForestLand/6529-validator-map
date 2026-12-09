<p align="center">
  <img src="docs/readme-assets/hero.png" alt="6529 Validator Map showing the global validator roster as a hexagonal world map" width="1200">
</p>

# 6529 Validator Map

[![Version: v0.1.0](https://img.shields.io/badge/version-v0.1.0-61d995.svg)](package.json)
[![CI](https://github.com/MagicForestLand/6529-validator-map/actions/workflows/ci.yml/badge.svg)](https://github.com/MagicForestLand/6529-validator-map/actions/workflows/ci.yml)
[![License: CC0-1.0](https://img.shields.io/badge/license-CC0--1.0-lightgrey.svg)](LICENSE)
[![Runtime dependencies: 0](https://img.shields.io/badge/runtime_dependencies-0-61d995.svg)](package.json)
[![Demo](https://img.shields.io/badge/demo-GitHub_Pages-61d995.svg)](https://magicforestland.github.io/6529-validator-map/)

A privacy-preserving, dependency-free browser map for the public 6529
validator network. It renders self-reported geography, validating TDH,
consensus participation, daily signing reliability and roster history from a
small aggregate JSON document.

This is an unofficial community project. It is not affiliated with or endorsed
by 6529.

**[Open the standalone demo →](https://magicforestland.github.io/6529-validator-map/)**
· [View the live Magic Forest integration](https://6529.magicforest.land/#map)

The standalone demo is generated from the dated, sanitized fixture in this
repository. It does not contact a validator or present itself as live data.

If you enjoy what Magic Forest is building, you can
[donate to the forest](https://magicforest.land/donate) or
[collect Mycelium Friends](https://mycelium.magicforest.land/) 🍄

## Four views, one stable map

The geography is assigned once from the latest roster. Historical modes turn
cells on and off without moving them, so the timeline shows growth rather than
layout noise. The dots are an intentionally illustrative layout: declared
countries stay inside their country, continent-only reports follow populated
areas, and undeclared locations are shown over open-ocean shipping routes. They
are never IP-derived or claimed as physical coordinates.

| Validators | TDH |
|---|---|
| ![Validator density view](docs/readme-assets/validators.png) | ![TDH gradient view](docs/readme-assets/tdh.png) |
| **Participation** | **Signing** |
| ![Consensus participation gradient](docs/readme-assets/participation.png) | ![Daily signing reliability gradient](docs/readme-assets/signing.png) |

### What each view means

- **Validators** shows machine density. A cell represents one machine until a
  geographic pool fills; the legend then encodes `2–4`, `5–9` or `10+` machines.
- **TDH** colours each machine by validating TDH. Its logarithmic gradient is
  normalized to the smallest and largest observed values so a skewed
  distribution remains readable.
- **Participation** measures whether a machine produced a vote or block in each
  sampled rolling 15-minute window. It measures observed consensus work, not
  physical server uptime.
- **Signing** is the share of completed eligible days on which a machine signed.
  The current day is excluded until it is complete.

The date slider uses one canonical latest layout. Moving backward removes cells
from that layout instead of relocating them. Historical TDH, participation and
signing appear only when a verified per-machine snapshot exists; unavailable
measurements remain explicitly unavailable.

Read [How the map works](docs/how-it-works.md) for the placement model, metric
formulas, historical coverage rules, source hierarchy and privacy boundaries.

## Architecture

![Local validator to privacy exporter to static JSON to map component](docs/readme-assets/architecture.svg)

The connected validator is authoritative. Optional historical enrichment is
off by default and is accepted only when its machine total exactly matches the
validator's local daily history.

Published data includes aggregate country/continent totals, anonymous machine
weights and anonymous performance readings. It excludes wallets, IP addresses,
machine/key identifiers, metro/state details, validator configuration and raw
logs. Missing geography remains unknown; it is never inferred from an IP.

## Quick start

![Import, connect and render](docs/readme-assets/setup.svg)

Copy the `src/` and `geometry/` directories into the same parent directory in
your project. Preserve that layout because the component imports its geometry
as `../geometry/network-geometry.js`. For example:

```text
public/validator-map/
├── geometry/network-geometry.js
└── src/
    ├── template.js
    ├── validator-map.css
    └── validator-map.js
```

Then:

```html
<link rel="stylesheet" href="/validator-map/src/validator-map.css">
<div id="map"></div>
<script type="module">
  import { createValidatorMap } from '/validator-map/src/validator-map.js';

  const map = createValidatorMap(document.querySelector('#map'), {
    dataUrl: '/network-map.json',
    validatorLabel: 'Magic Forest' // optional host-level override
  });

  // Later, if the host view is removed:
  // map.destroy();
</script>
```

Or pass an already validated object with `{ data }`. `dataUrl` defaults to
`./network-map.json`; responses older than 15 minutes are rejected unless
`maxAgeMs` is explicitly changed. See the runnable
[`examples/vanilla`](examples/vanilla) example and the versioned
[`network-map-v1.schema.json`](schema/network-map-v1.schema.json) contract.
Tagged GitHub releases also include a ready-to-vendor source archive.

## Export from your validator

The Python exporter has no third-party runtime dependencies. It expects the
6529 validator's read-only localhost API and writes one static JSON file.

```bash
sudo install -d /usr/local/lib/6529-validator-map /usr/local/share/6529-validator-map
sudo install -m 0755 exporter/exporter.py /usr/local/lib/6529-validator-map/
sudo install -m 0644 geometry/network-geometry.js /usr/local/share/6529-validator-map/
sudo install -m 0644 deploy/systemd/6529-validator-map.* /etc/systemd/system/
sudo install -d /etc/6529-validator-map
sudo install -m 0644 exporter/config.example.env /etc/6529-validator-map/exporter.env
sudo systemctl daemon-reload
sudo systemctl enable --now 6529-validator-map.timer
```

Set `VALIDATOR_MAP_LABEL` to the human-readable name you want in the legend.
The label and highlighted location are derived from the connected validator;
nothing in the component is tied to Magic Forest. A host application can use
`validatorLabel` to override the exported display label without changing the
aggregate location data.

Serve `/var/lib/6529-validator-map/public/network-map.json` from the same origin
as the page. If you deliberately host it on another origin, configure CORS on
that static route only. The service uses `DynamicUser=yes`, does not need root
at runtime and never restarts or modifies the validator.

Participation means a vote or block proposal observed by this validator in a
rolling 15-minute window. Signing is the share of completed eligible days on
which a machine signed. Neither metric claims physical server uptime.

## Data sources and related projects

| Project or dataset | How it is used |
|---|---|
| [6529](https://6529.io/) | Network context and the public ecosystem represented by the map. |
| [6529 Validator](https://6529.io/validator) | Primary source. The exporter reads the connected node's local, read-only roster, chain, block/vote and signing endpoints. |
| [Magic Forest Running 6529](https://6529.magicforest.land/#map) | Live reference integration and an example of a host-level validator identity. Its application repository is private, so the public component and exporter here remain the reusable source of record. |
| [Casa NUA — 6529 Network Data](https://github.com/Casa-NUA/6529-network-data) | Optional historical roster geography. A day is accepted only when its machine total exactly matches the connected validator's local history. Disabled by default. |
| [Natural Earth](https://www.naturalearthdata.com/downloads/50m-cultural-vectors/) · [terms](https://www.naturalearthdata.com/about/terms-of-use/) | Public-domain country boundaries and populated places used to build the stable hexagonal land geometry. |
| [World Bank/IMF — Global Shipping Traffic Density](https://datacatalog.worldbank.org/search/dataset/0037580/global-shipping-traffic-density) | CC BY 4.0 shipping-density data used only to distribute undeclared-location cells across plausible ocean routes. It never infers a validator location. |
| [6529LFG](https://6529lfg.xyz/) | Historical research/reference and a fallback used during the original production map's data reconstruction. It is not bundled or queried by this standalone exporter. |

The standalone exporter remains local-first: external history is optional,
strictly reconciled against the connected validator and never overrides its
current roster. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for
licensing details.

### Included enriched snapshot

[`fixtures/network-map.example.json`](fixtures/network-map.example.json) is a
sanitized, enriched public snapshot from 9 December 2026. It lets the example,
tests and README previews show geography, TDH, roster history, participation
and signing without a running validator. Its machine-readable
[`provenance record`](fixtures/network-map.example.provenance.json) pins the
snapshot checksum, date, totals and contributing sources. CI verifies that the
record still matches the fixture and that sensitive identifiers are absent.

The fixture is historical demonstration data, never a fallback for a live map.
Frequently changing snapshots should live in a dedicated data repository or
release artifacts rather than creating noisy commits in this codebase.

## Development

Node 20+ and Python 3.11+ are recommended.

```bash
npm ci
npm run check
npm run test:browser
```

For visual work, run `npm run serve`, then `npm run capture` in a second
terminal. README screenshots are generated from the checked-in public fixture,
making visual changes reviewable and reproducible.

## License and data attribution

Original code, documentation and artwork are dedicated under
[CC0-1.0](LICENSE). Bundled or optionally fetched source data keeps its own
terms: Natural Earth is public domain; the World Bank/IMF shipping dataset is
CC BY 4.0; the optional Casa NUA archive is MIT. See
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
