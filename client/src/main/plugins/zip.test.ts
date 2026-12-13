import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";

import { readZip, unwrapTopFolder } from "./zip.ts";

/** A zip of [files], each deflated unless [stored]; [lie] overstates each size. */
function zip(files: Record<string, string>, options: { stored?: boolean; lie?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const body = options.stored ? data : deflateRawSync(data);
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(options.stored ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length + (options.lie ?? 0), 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(options.stored ? 0 : 8, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length + (options.lie ?? 0), 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("a plugin's files come back, deflated or stored, with Finder's extras left out", () => {
  for (const stored of [false, true]) {
    const files = readZip(zip({ "plugin.json": "{}", "scripts/main.js": "cs.log(1)", "__MACOSX/._plugin.json": "x", "assets/.DS_Store": "x" }, { stored }));
    assert.deepEqual(
      files.map((f) => [f.name, f.data.toString()]),
      [
        ["plugin.json", "{}"],
        ["scripts/main.js", "cs.log(1)"],
      ],
    );
  }
});

test("a name that would land outside the plugin's folder refuses the whole zip", () => {
  for (const name of ["../evil.js", "/etc/passwd", "a/../../evil.js", "a\\..\\evil.js"]) {
    assert.throws(() => readZip(zip({ "plugin.json": "{}", [name]: "x" })), /outside its folder/, name);
  }
});

test("a file that does not unpack to its stated size is refused", () => {
  assert.throws(() => readZip(zip({ "plugin.json": "{}" }, { lie: 5 })));
});

test("something that is not a zip says so", () => {
  assert.throws(() => readZip(Buffer.from("not a zip at all, just some words")), /not a zip/);
});

test("a single top folder comes off, so a zipped folder installs like its contents", () => {
  const entries = [
    { name: "issues/plugin.json", data: Buffer.from("{}") },
    { name: "issues/main.js", data: Buffer.from("") },
  ];
  assert.deepEqual(unwrapTopFolder(entries).map((e) => e.name), ["plugin.json", "main.js"]);
  const flat = [{ name: "plugin.json", data: Buffer.from("{}") }, ...entries];
  assert.deepEqual(unwrapTopFolder(flat).map((e) => e.name), ["plugin.json", "issues/plugin.json", "issues/main.js"]);
});
