// Each plugin's files must stay within the app's per-plugin limit (512 KB), or the app shows it as an error.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = new URL("..", import.meta.url).pathname;
const LIMIT = 512 * 1024;
const size = d => fs.readdirSync(d, { withFileTypes: true })
  .reduce((n, e) => n + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);

for (const dir of fs.readdirSync(root).filter(d => fs.existsSync(path.join(root, d, "manifest.yaml")))) {
  test(`${dir} is within 512 KB`, () => assert.ok(size(path.join(root, dir)) <= LIMIT, `${dir} is ${size(path.join(root, dir))} bytes`));
}
