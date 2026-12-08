# zip.js

Vendored `@zip.js/zip.js` **2.23.0**, BSD-3-Clause (see `LICENSE`).
`zip.js` is the unmodified standalone ESM `index-native.min.js` from the npm tarball.
The npm archive has the following SHA-512 digest.

`K5obAqfrO7zhycnCupM9aaoZ9kx0SA0kv7+Z2oOUsdpWquv4s/Z4zyD7AdTqxrK3pgPM+ozaUi8kdRQbCWaIrQ==`

Source: https://registry.npmjs.org/@zip.js/zip.js/-/zip.js-2.23.0.tgz

The organizer imports this local module only when exporting ZIP. No CDN, service,
worker, or external WASM is needed. It uses native CompressionStream when available,
with the bundled JS codec as fallback. ZIP64 is selected by the library as needed.
