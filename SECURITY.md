# Security

## Reporting

Please report a suspected vulnerability privately through GitHub Security
Advisories. Do not include validator credentials, private keys, environment
files, logs, IP addresses, or unredacted node responses in an issue.

## Trust boundary

The browser component accepts only the documented aggregate JSON shape. The
exporter reads local, read-only validator endpoints and deliberately omits
wallets, machine codes, key identifiers, IP addresses, metro/state details and
service metadata. It never writes to or restarts the validator.

Run the exporter as an unprivileged user. The included systemd unit uses
`DynamicUser=yes` and a restricted filesystem by default.
