import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  hashVolumeIdentity,
  isAbsolutePath,
  normalizeRelativePath,
  validateDriveRelativePath,
} from "../shared/paths.ts";

describe("paths", () => {
  it("normalizes separators and trims", () => {
    assert.equal(normalizeRelativePath("\\Music\\\\A\\b.mp3\\"), "Music/A/b.mp3");
  });

  it("NFC-normalizes drive-relative paths (NFD disk vs NFC Serato)", () => {
    const nfd = "Music/Cafe\u0301/track.mp3"; // e + combining acute
    const nfc = "Music/Caf\u00e9/track.mp3";
    assert.equal(normalizeRelativePath(nfd), nfc);
    const ok = validateDriveRelativePath(nfd);
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.path, nfc);
  });

  it("detects absolute / home / windows paths", () => {
    assert.equal(isAbsolutePath("/Users/drew/Music"), true);
    assert.equal(isAbsolutePath("~/Music"), true);
    assert.equal(isAbsolutePath("C:\\Music\\a.mp3"), true);
    assert.equal(isAbsolutePath("Music/a.mp3"), false);
  });

  it("accepts drive-relative music paths", () => {
    const ok = validateDriveRelativePath("Music/DJ/track.mp3");
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.path, "Music/DJ/track.mp3");
  });

  it("rejects absolute, traversal, and forbidden segments", () => {
    assert.equal(validateDriveRelativePath("/Users/drew/Music/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("~/Music/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("Music/../etc/passwd").ok, false);
    assert.equal(validateDriveRelativePath("Users/drew/Music/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("Volumes/SSD/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("").ok, false);
  });

  it("hashes volume identity stably", async () => {
    const a = await hashVolumeIdentity("ABCDEF-1234");
    const b = await hashVolumeIdentity("abcdef-1234");
    assert.equal(a, b);
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(a, await hashVolumeIdentity("other-uuid"));
  });
});
