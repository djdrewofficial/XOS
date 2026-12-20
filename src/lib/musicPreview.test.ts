import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cleanPreviewArtist,
  cleanPreviewTitle,
  extractEmbeddedArtistTitle,
  extractFeaturedArtistsFromTitle,
  extractPrimaryArtist,
  pickVerifiedPreview,
  resolveMusicPreviewUrl,
  splitArtistNames,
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

function jsonResponse(body: unknown, ok = true, status?: number): Response {
  return {
    ok,
    status: status ?? (ok ? 200 : 500),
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

  it("multi-artist: Back That Azz Up / Juvenile, Lil Wayne & Manny Fresh matches Juvenile", () => {
    const picked = pickVerifiedPreview(
      "Back That Azz Up",
      "Juvenile, Lil Wayne & Manny Fresh",
      [
        cand({
          providerId: "good",
          title: "Back That Azz Up",
          artist: "Juvenile",
          previewUrl: "https://preview.example/back.mp3",
        }),
      ],
    );
    assert.ok(picked);
    assert.equal(picked!.matchedTitle, "Back That Azz Up");
    assert.equal(picked!.matchedArtist, "Juvenile");
    assert.equal(picked!.url, "https://preview.example/back.mp3");
  });

  it("multi-artist prefers candidates that also credit featured artists", () => {
    const picked = pickVerifiedPreview(
      "Back That Azz Up",
      "Juvenile, Lil Wayne & Manny Fresh",
      [
        cand({
          providerId: "plain",
          title: "Back That Azz Up",
          artist: "Juvenile",
          previewUrl: "https://preview.example/plain.mp3",
        }),
        cand({
          providerId: "feat",
          title: "Back That Azz Up (feat. Lil Wayne & Mannie Fresh)",
          artist: "Juvenile",
          previewUrl: "https://preview.example/feat.mp3",
        }),
      ],
    );
    assert.ok(picked);
    assert.equal(picked!.url, "https://preview.example/feat.mp3");
    assert.match(picked!.matchedTitle, /feat/i);
  });

  it("multi-artist still rejects karaoke / lullaby / wrong title", () => {
    assert.equal(
      pickVerifiedPreview("Back That Azz Up", "Juvenile, Lil Wayne & Manny Fresh", [
        cand({
          providerId: "karaoke",
          title: "Back That Azz Up",
          artist: "Karaoke Kit",
          album: "In the Style of Juvenile",
          previewUrl: "https://preview.example/k.mp3",
        }),
      ]),
      null,
    );

    assert.equal(
      pickVerifiedPreview("Back That Azz Up", "Juvenile, Lil Wayne & Manny Fresh", [
        cand({
          providerId: "wrong-title",
          title: "Slow Motion",
          artist: "Juvenile",
          previewUrl: "https://preview.example/slow.mp3",
        }),
      ]),
      null,
    );

    assert.equal(
      pickVerifiedPreview("Back That Azz Up", "Juvenile, Lil Wayne & Manny Fresh", [
        cand({
          providerId: "remix",
          title: "Back That Azz Up (Club Remix)",
          artist: "Juvenile",
          previewUrl: "https://preview.example/remix.mp3",
        }),
      ]),
      null,
    );
  });

  it("comma-separated multi-artist accepts either listed artist", () => {
    const bill = pickVerifiedPreview(
      "(I've Had) The Time of My Life",
      "Bill Medley, Jennifer Warnes",
      [
        cand({
          providerId: "bill",
          title: "(I've Had) The Time of My Life",
          artist: "Bill Medley",
          previewUrl: "https://preview.example/bill.mp3",
        }),
      ],
    );
    assert.ok(bill);
    assert.equal(bill!.matchedArtist, "Bill Medley");

    const jennifer = pickVerifiedPreview(
      "(I've Had) The Time of My Life",
      "Bill Medley, Jennifer Warnes",
      [
        cand({
          providerId: "jw",
          title: "(I've Had) The Time of My Life",
          artist: "Jennifer Warnes",
          previewUrl: "https://preview.example/jw.mp3",
        }),
      ],
    );
    assert.ok(jennifer);
    assert.equal(jennifer!.matchedArtist, "Jennifer Warnes");
  });

  it("title (ft./feat.) accepts a candidate credited to the featured artist", () => {
    const picked = pickVerifiedPreview("We Found Love (ft. Rihanna)", "Calvin Harris", [
      cand({
        providerId: "rihanna",
        title: "We Found Love",
        artist: "Rihanna",
        previewUrl: "https://preview.example/wfl.mp3",
      }),
    ]);
    assert.ok(picked);
    assert.equal(picked!.matchedArtist, "Rihanna");
    assert.equal(picked!.url, "https://preview.example/wfl.mp3");
  });

  it("allows candidate title that adds (feat. …) to an otherwise matching title", () => {
    const picked = pickVerifiedPreview(
      "Let's Get Married (ReMarqable Remix)",
      "Jagged Edge",
      [
        cand({
          providerId: "feat-run",
          title: "Let's Get Married (ReMarqable Remix) (feat. Run)",
          artist: "Jagged Edge",
          previewUrl: "https://preview.example/married.mp3",
        }),
      ],
    );
    assert.ok(picked);
    assert.match(picked!.matchedTitle, /feat\.?\s*Run/i);
  });

  it("rejects Top Of Cars Open Verse Challenge for Top Of Cars", () => {
    const picked = pickVerifiedPreview("Top Of Cars", "Lil M.U.", [
      cand({
        providerId: "challenge",
        title: "Top Of Cars Open Verse Challenge",
        artist: "Lil M.U.",
        previewUrl: "https://preview.example/challenge.mp3",
      }),
    ]);
    assert.equal(picked, null);
  });

  it("Red Nose / Sage the Gemini matches the real track", () => {
    const picked = pickVerifiedPreview("Red Nose", "Sage the Gemini", [
      cand({
        providerId: "good",
        title: "Red Nose",
        artist: "Sage the Gemini",
        previewUrl: "https://preview.example/rednose.mp3",
      }),
    ]);
    assert.ok(picked);
    assert.equal(picked!.matchedTitle, "Red Nose");
    assert.equal(picked!.matchedArtist, "Sage the Gemini");
  });

  it("CUPID - FLEX must NOT match Cupid Shuffle", () => {
    const picked = pickVerifiedPreview(
      "CUPID - FLEX dance song) #FlexLinedancechallenge",
      "Cupid",
      [
        cand({
          providerId: "shuffle",
          title: "Cupid Shuffle",
          artist: "Cupid",
          previewUrl: "https://preview.example/shuffle.mp3",
        }),
      ],
    );
    assert.equal(picked, null);
  });

  it("cleans - Topic / VEVO artist suffixes before matching", () => {
    const topic = pickVerifiedPreview("Stick and Roll (Radio)", "Desloc Piccalo - Topic", [
      cand({
        providerId: "good",
        title: "Stick and Roll (Radio Edit)",
        artist: "Desloc Piccalo",
        previewUrl: "https://preview.example/stick.mp3",
      }),
    ]);
    assert.ok(topic);
    assert.equal(topic!.matchedArtist, "Desloc Piccalo");

    const vevo = pickVerifiedPreview("CHANEL", "TylaVEVO", [
      cand({
        providerId: "tyla",
        title: "CHANEL",
        artist: "Tyla",
        previewUrl: "https://preview.example/chanel.mp3",
      }),
    ]);
    assert.ok(vevo);
    assert.equal(vevo!.matchedArtist, "Tyla");
  });
});

describe("cleanPreviewArtist / cleanPreviewTitle", () => {
  it("strips trailing - Topic (case-insensitive)", () => {
    assert.equal(cleanPreviewArtist("Desloc Piccalo - Topic"), "Desloc Piccalo");
    assert.equal(cleanPreviewArtist("69 Boyz - Topic"), "69 Boyz");
    assert.equal(cleanPreviewArtist("J Balvin - TOPIC"), "J Balvin");
  });

  it("strips trailing VEVO from artist handles", () => {
    assert.equal(cleanPreviewArtist("TylaVEVO"), "Tyla");
    assert.equal(cleanPreviewArtist("acdcVEVO"), "acdc");
    assert.equal(cleanPreviewArtist("ACDCVEVO"), "ACDC");
  });

  it("strips hashtags, junk paren noise, and unmatched brackets from titles", () => {
    assert.equal(
      cleanPreviewTitle("Tyla - CHANEL (Official Music Video)"),
      "Tyla - CHANEL",
    );
    assert.equal(
      cleanPreviewTitle("All I Do Is Win (Super Clean Edit)"),
      "All I Do Is Win",
    );
    assert.equal(
      cleanPreviewTitle("FLEX dance song) #FlexLinedancechallenge"),
      "FLEX dance song",
    );
    // Keep meaningful version cues.
    assert.equal(cleanPreviewTitle("Stick and Roll (Radio)"), "Stick and Roll (Radio)");
  });
});

describe("extractEmbeddedArtistTitle / featured artists", () => {
  it("extracts Artist - Song from manual YouTube titles", () => {
    assert.deepEqual(
      extractEmbeddedArtistTitle("Stevie Wonder - As", "johnniewalker23"),
      { artist: "Stevie Wonder", title: "As" },
    );
    assert.deepEqual(
      extractEmbeddedArtistTitle("Tyla - CHANEL (Official Music Video)", "TylaVEVO"),
      { artist: "Tyla", title: "CHANEL" },
    );
    assert.deepEqual(
      extractEmbeddedArtistTitle("F.L.Y-Swag Surfin", "uploader"),
      { artist: "F.L.Y", title: "Swag Surfin" },
    );
    assert.deepEqual(
      extractEmbeddedArtistTitle("AC DC - T.N.T.", "channel"),
      { artist: "AC DC", title: "T.N.T." },
    );
    assert.deepEqual(
      extractEmbeddedArtistTitle(
        "Dj Khaled - All I Do Is Win (Super Clean Edit)",
        "Someone",
      ),
      { artist: "Dj Khaled", title: "All I Do Is Win" },
    );
    const sza = extractEmbeddedArtistTitle(
      "SZA - 30 For 30 ft. Kendrick Lamar",
      "random",
    );
    assert.ok(sza);
    assert.equal(sza!.artist, "SZA");
    assert.match(sza!.title, /30 For 30/i);
  });

  it("does not treat edition dash suffixes as embedded artists", () => {
    assert.equal(
      extractEmbeddedArtistTitle("We Found Love - Radio Edit", "Rihanna"),
      null,
    );
  });

  it("extracts featured artists from titles", () => {
    assert.deepEqual(extractFeaturedArtistsFromTitle("We Found Love (ft. Rihanna)"), [
      "Rihanna",
    ]);
    assert.deepEqual(
      extractFeaturedArtistsFromTitle("Give Me Everything (feat. Ne-Yo, Afrojack & Nayer)"),
      ["Ne-Yo", "Afrojack", "Nayer"],
    );
  });
});

describe("extractPrimaryArtist / splitArtistNames", () => {
  it("extracts Juvenile from a Vibo multi-artist string", () => {
    assert.deepEqual(splitArtistNames("Juvenile, Lil Wayne & Manny Fresh"), [
      "Juvenile",
      "Lil Wayne",
      "Manny Fresh",
    ]);
    assert.equal(extractPrimaryArtist("Juvenile, Lil Wayne & Manny Fresh"), "Juvenile");
  });

  it("handles feat./ft./x/with/and separators", () => {
    assert.equal(extractPrimaryArtist("Drake feat. Rihanna"), "Drake");
    assert.equal(extractPrimaryArtist("Drake ft. Rihanna"), "Drake");
    assert.equal(extractPrimaryArtist("Drake featuring Rihanna"), "Drake");
    assert.equal(extractPrimaryArtist("Calvin Harris x Disciples"), "Calvin Harris");
    assert.equal(extractPrimaryArtist("Beyoncé with Jay-Z"), "Beyoncé");
    assert.deepEqual(splitArtistNames("Bill Medley and Jennifer Warnes"), [
      "Bill Medley",
      "Jennifer Warnes",
    ]);
  });

  it("leaves a single artist unchanged", () => {
    assert.equal(extractPrimaryArtist("Bad Bunny"), "Bad Bunny");
    assert.deepEqual(splitArtistNames("Bad Bunny"), ["Bad Bunny"]);
    // "Sage the Gemini" must not split on a false separator.
    assert.deepEqual(splitArtistNames("Sage the Gemini"), ["Sage the Gemini"]);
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

  it("retries iTunes with primaryArtist when the full multi-artist query misses", async () => {
    const seenTerms: string[] = [];
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        const term = decodeURIComponent((url.match(/term=([^&]+)/) ?? [])[1] ?? "");
        seenTerms.push(term);
        // Full multi-artist misspelled query returns nothing useful.
        if (/Manny Fresh/i.test(term)) {
          return jsonResponse({ results: [] });
        }
        // Primary-artist retry finds Juvenile's track.
        if (/^Juvenile\b/i.test(term) && /Back That Azz Up/i.test(term)) {
          return jsonResponse({
            results: [
              {
                trackId: 42,
                trackName: "Back That Azz Up",
                artistName: "Juvenile",
                previewUrl: "https://itunes.example/back.m4a",
              },
            ],
          });
        }
        return jsonResponse({ results: [] });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl(
      "Back That Azz Up",
      "Juvenile, Lil Wayne & Manny Fresh",
      { fetchFn },
    );
    assert.equal(result.source, "itunes");
    assert.equal(result.url, "https://itunes.example/back.m4a");
    assert.equal(result.matchedArtist, "Juvenile");
    assert.ok(seenTerms.some((t) => /Manny Fresh/i.test(t)), "searched full artist first");
    assert.ok(
      seenTerms.some((t) => /^Juvenile\b/i.test(t) && !/Lil Wayne/i.test(t)),
      "retried with primary artist",
    );
  });

  it("Stick and Roll / Desloc Piccalo - Topic resolves via Deezer when iTunes returns 403", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({}, false, 403);
      }
      if (url.includes("api.deezer.com")) {
        const q = decodeURIComponent((url.match(/q=([^&]+)/) ?? [])[1] ?? "");
        assert.match(q, /Desloc Piccalo/i);
        assert.doesNotMatch(q, /Topic/i);
        return jsonResponse({
          data: [
            {
              id: 7,
              title: "Stick and Roll",
              preview: "https://deezer.example/stick.mp3",
              artist: { name: "Desloc Piccalo" },
            },
          ],
        });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl(
      "Stick and Roll (Radio)",
      "Desloc Piccalo - Topic",
      { fetchFn },
    );
    assert.equal(result.source, "deezer");
    assert.equal(result.url, "https://deezer.example/stick.mp3");
    assert.ok(result.providerIssues?.some((i) => i.provider === "itunes" && i.status === 403));
  });

  it("Stick and Roll resolves via Deezer when iTunes returns 429", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({}, false, 429);
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({
          data: [
            {
              id: 7,
              title: "Stick and Roll (Radio Edit)",
              preview: "https://deezer.example/stick.mp3",
              artist: { name: "Desloc Piccalo" },
            },
          ],
        });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl(
      "Stick and Roll (Radio)",
      "Desloc Piccalo - Topic",
      { fetchFn },
    );
    assert.equal(result.source, "deezer");
    assert.ok(result.providerIssues?.some((i) => i.provider === "itunes" && i.status === 429));
  });

  it("Top Of Cars rejects iTunes challenge track and resolves on Deezer", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({
          results: [
            {
              trackId: 1,
              trackName: "Top Of Cars Open Verse Challenge",
              artistName: "Lil M.U.",
              previewUrl: "https://itunes.example/challenge.m4a",
            },
          ],
        });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({
          data: [
            {
              id: 2,
              title: "Top Of Cars",
              preview: "https://deezer.example/topofcars.mp3",
              artist: { name: "Lil M.U." },
            },
          ],
        });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Top Of Cars", "Lil M.U.", { fetchFn });
    assert.equal(result.source, "deezer");
    assert.equal(result.url, "https://deezer.example/topofcars.mp3");
    assert.equal(result.matchedTitle, "Top Of Cars");
  });

  it("Red Nose / Sage the Gemini resolves on iTunes", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({
          results: [
            {
              trackId: 9,
              trackName: "Red Nose",
              artistName: "Sage the Gemini",
              previewUrl: "https://itunes.example/rednose.m4a",
            },
          ],
        });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Red Nose", "Sage the Gemini", { fetchFn });
    assert.equal(result.source, "itunes");
    assert.equal(result.url, "https://itunes.example/rednose.m4a");
  });

  it("retries with embedded Artist - Song from YouTube manual import titles", async () => {
    const seenItunes: string[] = [];
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        const term = decodeURIComponent((url.match(/term=([^&]+)/) ?? [])[1] ?? "");
        seenItunes.push(term);
        if (/johnniewalker23/i.test(term)) {
          return jsonResponse({ results: [] });
        }
        if (/Stevie Wonder/i.test(term) && /\bAs\b/i.test(term)) {
          return jsonResponse({
            results: [
              {
                trackId: 11,
                trackName: "As",
                artistName: "Stevie Wonder",
                previewUrl: "https://itunes.example/as.m4a",
              },
            ],
          });
        }
        return jsonResponse({ results: [] });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Stevie Wonder - As", "johnniewalker23", {
      fetchFn,
    });
    assert.equal(result.source, "itunes");
    assert.equal(result.url, "https://itunes.example/as.m4a");
    assert.equal(result.matchedArtist, "Stevie Wonder");
    assert.ok(seenItunes.some((t) => /johnniewalker23/i.test(t)));
    assert.ok(seenItunes.some((t) => /Stevie Wonder/i.test(t) && /\bAs\b/i.test(t)));
  });

  it("TylaVEVO + Artist - Song Official Music Video resolves after cleaning", async () => {
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        const term = decodeURIComponent((url.match(/term=([^&]+)/) ?? [])[1] ?? "");
        assert.doesNotMatch(term, /VEVO/i);
        assert.doesNotMatch(term, /Official Music Video/i);
        return jsonResponse({
          results: [
            {
              trackId: 12,
              trackName: "CHANEL",
              artistName: "Tyla",
              previewUrl: "https://itunes.example/chanel.m4a",
            },
          ],
        });
      }
      if (url.includes("api.deezer.com")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl(
      "Tyla - CHANEL (Official Music Video)",
      "TylaVEVO",
      { fetchFn },
    );
    assert.equal(result.source, "itunes");
    assert.equal(result.url, "https://itunes.example/chanel.m4a");
    assert.equal(result.matchedArtist, "Tyla");
  });

  it("Deezer title-only search still enforces strict artist verification", async () => {
    const seenDeezer: string[] = [];
    const fetchFn: PreviewFetch = async (url) => {
      if (url.includes("itunes.apple.com")) {
        return jsonResponse({ results: [] });
      }
      if (url.includes("api.deezer.com")) {
        const q = decodeURIComponent((url.match(/q=([^&]+)/) ?? [])[1] ?? "");
        seenDeezer.push(q);
        // Artist+title miss.
        if (/Lil M\.U\./i.test(q)) {
          return jsonResponse({ data: [] });
        }
        // Title-only hit — wrong artist must still be rejected; correct artist accepted.
        if (/^Top Of Cars$/i.test(q.trim())) {
          return jsonResponse({
            data: [
              {
                id: 1,
                title: "Top Of Cars",
                preview: "https://deezer.example/wrong.mp3",
                artist: { name: "Some Cover Band" },
              },
              {
                id: 2,
                title: "Top Of Cars",
                preview: "https://deezer.example/topofcars.mp3",
                artist: { name: "Lil M.U." },
              },
            ],
          });
        }
        return jsonResponse({ data: [] });
      }
      return jsonResponse({}, false);
    };

    const result = await resolveMusicPreviewUrl("Top Of Cars", "Lil M.U.", { fetchFn });
    assert.equal(result.source, "deezer");
    assert.equal(result.url, "https://deezer.example/topofcars.mp3");
    assert.ok(seenDeezer.some((q) => /^Top Of Cars$/i.test(q.trim())), "tried title-only");
  });

  it("records timeout provider issues without returning a match", async () => {
    const fetchFn: PreviewFetch = async () => {
      const err = new Error("aborted");
      err.name = "AbortError";
      throw err;
    };

    const result = await resolveMusicPreviewUrl("Monaco", "Bad Bunny", {
      fetchFn,
      timeoutMs: 50,
    });
    assert.equal(result.url, null);
    assert.ok(result.providerIssues?.some((i) => i.status === "timeout"));
  });
});
