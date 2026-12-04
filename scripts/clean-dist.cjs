#!/usr/bin/env node
// Removes the build output before a build, so nothing compiled earlier (from another branch or a
// deleted source file) can be published. Only `dist` of this package is ever removed: a `dist` that
// is a link, or that resolves anywhere else, is refused and left as it is.
const { lstatSync, realpathSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');

const packageRoot = resolve(process.argv[2] ?? join(__dirname, '..'));
const dist = join(packageRoot, 'dist');
const stat = lstatSync(dist, { throwIfNoEntry: false });
if (!stat) process.exit(0);
if (stat.isSymbolicLink() || !stat.isDirectory() || realpathSync.native(dist) !== join(realpathSync.native(packageRoot), 'dist')) {
  console.error(`clean-dist: refusing to remove ${dist}: it is not a plain directory of this package. Move it away, then build again`);
  process.exit(1);
}
rmSync(dist, { recursive: true });
