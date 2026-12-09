# Third-party notices

The CC0 dedication in [`LICENSE`](LICENSE) applies to original work in this
repository. It does not replace the terms below.

## Natural Earth

The world geometry is derived from Natural Earth 1:50m countries and populated
places. Natural Earth data is in the public domain.

https://www.naturalearthdata.com/about/terms-of-use/

## Global Shipping Traffic Density

Ocean hex support is derived from the World Bank/IMF Global Shipping Traffic
Density dataset, licensed under Creative Commons Attribution 4.0 International.
The source is credited in the generated geometry and build script.

https://datacatalog.worldbank.org/search/dataset/0037580/global-shipping-traffic-density

## Casa NUA 6529 network archive

Optional historical roster enrichment can read the public Casa NUA
`6529-network-data` archive. Its repository is distributed under the MIT
License. The exporter disables this network source by default and accepts a day
only when its machine total exactly matches the connected validator's local
history.

https://github.com/Casa-NUA/6529-network-data

## 6529LFG

[6529LFG](https://6529lfg.xyz/) was used as a fallback during reconstruction
of a small number of historical participation days in the original production
map. The bundled demo fixture contains only the resulting anonymous aggregate
readings; it does not contain 6529LFG code, raw responses, machine identifiers
or account data. The standalone exporter does not query 6529LFG.

No public software or dataset license for 6529LFG was identified when this
notice was written. Accordingly, the project treats it as attributed
historical provenance, not as a bundled reusable data source.
