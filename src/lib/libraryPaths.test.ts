import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  validateDriveRelativePath,
  isAbsolutePath,
  normalizeRelativePath,
} from "../../apps/library-scanner/shared/paths";

describe("library path validation", () => {
  it("accepts drive-relative audio paths", () => {
    const ok = validateDriveRelativePath("Music/Pop/track.mp3");
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.path, "Music/Pop/track.mp3");
  });

  it("rejects absolute unix paths", () => {
    assert.equal(validateDriveRelativePath("/Users/drew/Music/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("/Volumes/SSD/Music/a.mp3").ok, false);
    assert.equal(isAbsolutePath("/tmp/x"), true);
  });

  it("rejects tilde and home prefixes", () => {
    assert.equal(validateDriveRelativePath("~/Music/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("Users/drew/Music/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("Volumes/SSD/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("home/drew/a.mp3").ok, false);
  });

  it("rejects traversal", () => {
    assert.equal(validateDriveRelativePath("Music/../Etc/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("..\\Windows\\a.mp3").ok, false);
  });

  it("rejects Users/Volumes segments mid-path", () => {
    assert.equal(validateDriveRelativePath("backup/Users/secret/a.mp3").ok, false);
    assert.equal(validateDriveRelativePath("x/Volumes/y/a.mp3").ok, false);
  });

  it("normalizes separators", () => {
    assert.equal(normalizeRelativePath("Music\\\\Pop//a.mp3"), "Music/Pop/a.mp3");
  });

  it("NFC-normalizes paths before accept", () => {
    const nfd = "Music/Cafe\u0301/a.mp3";
    const ok = validateDriveRelativePath(nfd);
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.path, "Music/Caf\u00e9/a.mp3");
  });
});
