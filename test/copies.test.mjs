// Herdr refuses imports from another mod's folder, so some files exist once per mod: they must stay the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const COPIES = {
  "follow.js": ["changes-fp", "files-fp", "tabs-fp"],
  "guard.js": ["changes-fp", "files-fp", "tabs-fp"],
  "sh.js": ["changes-fp", "file-preview", "files-fp"],
  "lang.js": ["file-preview", "files-fp"],
  "markdown.js": ["file-preview", "files-fp"],
  "source.js": ["file-preview", "files-fp"],
};
const read = async (mod, name) => (await readFile(new URL(`../home/mods/${mod}/${name}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");

for (const [name, [first, ...others]] of Object.entries(COPIES)) {
  test(`${name} is the same in ${[first, ...others].join(", ")}`, async () => {
    const text = await read(first, name);
    for (const mod of others) assert.ok((await read(mod, name)) === text, `${mod}/${name} differs from ${first}/${name}: copy the one you changed over the others`);
  });
}
