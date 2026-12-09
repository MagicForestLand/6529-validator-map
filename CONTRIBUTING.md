# Contributing

Small, focused pull requests are welcome.

1. Create a branch from `main`.
2. Run `npm ci`, `npm run check`, and `npm run test:browser`.
3. If rendering changes, run `npm run serve` and `npm run capture` in another
   terminal, then review every changed image.
4. Open a pull request describing the data/privacy impact.

Never commit validator state, wallet or key material, certificates, database
files, environment files, authentication hashes, server logs, IP addresses or
raw private node responses. Fixture changes must pass the privacy test.

By contributing original work, you agree to dedicate it under CC0-1.0. Data
with different terms must stay clearly attributed in
`THIRD_PARTY_NOTICES.md`.
