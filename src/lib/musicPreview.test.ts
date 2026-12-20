import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  pickVerifiedPreview,
  resolveMusicPreviewUrl,
  type PreviewFetch,
} from "./musicPreview.ts";
import type { SpotifyMatchCandidate } from "./planningMcpWrites.ts";

const cand = (
  over: Partial<SpotifyMatchCandidate> & Pick<SpotifyMatchCandidate, "providerId" | "title" | "artist">,
): SpotifyMatchCandidate => ({
  album: null,
  previewUrl: "https://preview.example/ok.mp3",
  ...over,
});

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  } as Response;
}

describe("pickVerifiedPreview", () => {
  it("Monaco / Bad Bunny must NOT return NUEVAYoL", () => {
    const picked = pickVerifiedPreview("Monaco", "Bad Bunny", [
      cand({
        providerId: "wrong",
        title: "NUEVAYoL",
        artist: "Bad Bunny",
        previewUrl: "https://preview.example/nuevayol.mp3",
      }),
      cand({
        providerId: "good",
        title: "MONACO",
        artist: "Bad Bunny",
        previewUrl: "https://preview.example/monaco.mp3",
      }),
    ]);
    assert.ok(picked);
    assert.equal(picked!.matchedTitle, "MONACO");
    assert.equal(picked!.url, "https://preview.example/monaco.mp3");
  });

  it("Monaco / Bad Bunny returns null when only NUEVAYoL is available", () => {
    const picked = pickVerifiedPreview("Monaco", "Bad Bunny", [
      cand({
        providerId: "wrong",
        title: "NUEVAYoL",
        artist: "Bad Bunny",
        previewUrl: "https://preview.example/nuevayol.mp3",
      }),
    ]);
    assert.equal(picked, null);
  });

  it("Titi Me Pregunto / Bad Bunny must NOT return a Rockabye Baby lullaby", () => {
    const picked = pickVerifiedPreview("Titi Me Pregunto", "Bad Bunny", [
      cand({
        providerId: "lullaby",
        title: "Titi Me Pregunto",
        artist: "Rockabye Baby!",
        album: "Lullaby Renditions of Bad Bunny",
        previewUrl: "https://preview.example/lullaby.mp3",
      }),
      cand({
        providerId: "good",
        title: "Tití Me Preguntó",
        artist: "Bad Bunny",
        previewUrl: "https://preview.example/titi.mp3",
      }),
    ]);
    assert.ok(picked);
    assert.match(picked!.matchedTitle, /Tit[ií] Me Pregunt/i);
    assert.equal(picked!.matchedArtist, "Bad Bunny");
    assert.equal(picked!.url, "https://preview.example/titi.mp3");
  });

  it("Titi Me Pregunto returns null when only a lullaby candidate exists", () => {
    const picked = pickVerifiedPreview("Titi Me Pregunto", "Bad Bunny", [
      cand({
        providerId: "lullaby",
        title: "Titi Me Pregunto",
        artist: "Rockabye Baby!",
        album: "Lullaby Renditions of Bad Bunny",
        previewUrl: "https://preview.example/lullaby.mp3",
      }),
    ]);
    assert.equal(picked, null);
  });

  it("allows instrumental/acoustic/cover/karaoke when the request asks for it", () => {
    const instrumental = pickVerifiedPreview("Shape of You Instrumental", "Ed Sheeran", [
      cand({
        providerId: "inst",
        title: "Shape of You (Instrumental)",
        artist: "Ed Sheeran",
        previewUrl: "https://preview.example/inst.mp3",
      }),
    ]);
    assert.ok(instrumental);

    const acoustic = pickVerifiedPreview("Stay With Me Acoustic", "Sam Smith", [
      cand({
        providerId: "ac",
        title: "Stay With Me - Acoustic",
        artist: "Sam Smith",
        previewUrl: "https://preview.example/ac.mp3",
      }),
    ]);
    assert.ok(acoustic);

    const karaoke = pickVerifiedPreview("We Found Love Karaoke", "Rihanna", [
      cand({
        providerId: "k",
        title: "We Found Love (Karaoke Version)",
        artist: "Karaoke Kit",
        album: "In the Style of Rihanna",
        previewUrl: "https://preview.example/k.mp3",
      }),
    ]);
    assert.ok(karaoke);

    const cover = pickVerifiedPreview("Yellow Piano Cover", "Coldplay", [
      cand({
        providerId: "c",
        title: "Yellow (Piano Cover)",
        artist: "Piano Dreamers",
        previewUrl: "https://preview.example/c.mp3",
      }),
    ]);
    assert.ok(cover);
  });

  it("rejects candidates that have no previewUrl even if title matches", () => {
    const picked = pickVerifiedPreview("Monaco", "Bad Bunny", [
      cand({
        providerId: "noprev",
        title: "MONACO",
        artist: "Bad Bunny",
        previewUrl: null,
      }),
    ]);
    assert.equal(picked, null);
  });
});

describe("resolveMusicPreviewUrl (mocked fetch)", () => {
  it("falls back to Deezer when iTunes has no verified preview", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({
          results: [
            {
              trackId: 1,
              trackName: "NUEVAYoL",
              artistName: "Bad Bunny",
              previewUrl: "https://itunes.example/nuevayol.m4a",
            },
          ],
        });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({
          data: [
            {
              id: 99,
              title: "MONACO",
              preview: "https://deezer.example/monaco.mp3",
              artist: { name: "Bad Bunny" },
              album: { title: "nadie sabe lo que va a pasar mañana" },
            },
          ],
        });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Monaco", "Bad Bunny", { fetchFn });
    assert.equal(result.source, "deezer");
    assert.equal(result.url, "https://deezer.example/monaco.mp3");
    assert.equal(result.matchedTitle, "MONACO");
  });

  it("returns null when neither iTunes nor Deezer has a verified match", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({
          results: [
            {
              trackId: 1,
              trackName: "NUEVAYoL",
              artistName: "Bad Bunny",
              previewUrl: "https://itunes.example/nuevayol.m4a",
            },
          ],
        });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({
          data: [
            {
              id: 2,
              title: "NUEVAYoL",
              preview: "https://deezer.example/nuevayol.mp3",
              artist: { name: "Bad Bunny" },
            },
          ],
        });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Monaco", "Bad Bunny", { fetchFn });
    assert.equal(result.url, null);
    assert.equal(result.source, null);
  });

  it("never returns an unverified first iTunes hit (limit=1 behavior regression)", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        assert.match(url, /limit=20/);
        return jsonResponse({
          results: [
            {
              trackId: 1,
              trackName: "Titi Me Pregunto",
              artistName: "Rockabye Baby!",
              collectionName: "Lullaby Renditions of Bad Bunny",
              previewUrl: "https://itunes.example/lullaby.m4a",
            },
          ],
        });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Titi Me Pregunto", "Bad Bunny", { fetchFn });
    assert.equal(result.url, null);
  });
});
