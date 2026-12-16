import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUDIO_EXTENSIONS, isAudioFileName, audioExtensionOf } from "../shared/audioExt.ts";

describe("audioExt", () => {
  it("includes Serato audio and video extensions", () => {
    for (const ext of ["mp3", "m4a", "flac", "wav", "aiff", "mp4", "m4v", "mov"]) {
      assert.ok(AUDIO_EXTENSIONS.includes(ext as (typeof AUDIO_EXTENSIONS)[number]), ext);
      assert.equal(isAudioFileName(`Track.${ext}`), true);
      assert.equal(audioExtensionOf(`Track.${ext}`), ext);
    }
  });

  it("rejects AppleDouble and unknown types", () => {
    assert.equal(isAudioFileName("._Track.mp3"), false);
    assert.equal(isAudioFileName(".hidden.mp3"), false);
    assert.equal(isAudioFileName("clip.avi"), false);
  });
});
