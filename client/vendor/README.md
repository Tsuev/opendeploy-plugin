# Vendored client dependencies

The CLI ships with its only runtime dependencies vendored in this folder, so
installing or updating the plugin does not require `npm install` or network
access to the npm registry.

- `yazl/` — yazl 3.3.1 (MIT), https://github.com/thejoshwolfe/yazl;
  `require("buffer-crc32")` is redirected to the vendored copy below.
- `buffer-crc32.cjs` — buffer-crc32 1.0.0 (MIT),
  https://github.com/brianloveswords/buffer-crc32.

Both licenses are kept next to the files. On update, re-copy the upstream
files and re-apply the require path change in `yazl/index.js`.
