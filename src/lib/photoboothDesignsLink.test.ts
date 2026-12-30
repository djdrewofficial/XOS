import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
  DEFAULT_PHOTOBOOTH_DESIGNS_URL,
  isPhotoboothDesignsColumnMissing,
  normalizePhotoboothDesignsLabel,
  normalizePhotoboothDesignsUrl,
  photoboothDesignsUrlForStorage,
  resolvePhotoboothDesignsCta,
} from "./photoboothDesignsLink.ts";

describe("photobooth designs link defaults", () => {
  it("defaults to the Xpress photobooth-templates page", () => {
    assert.equal(DEFAULT_PHOTOBOOTH_DESIGNS_URL, "https://xpressdjs.com/photobooth-templates/");
    assert.equal(DEFAULT_PHOTOBOOTH_DESIGNS_LABEL, "Browse photo-strip designs");
  });

  it("normalize treats blank as null (storage layer decides empty vs null)", () => {
    assert.equal(normalizePhotoboothDesignsUrl(""), null);
    assert.equal(normalizePhotoboothDesignsUrl("   "), null);
    assert.equal(normalizePhotoboothDesignsUrl(null), null);
  });

  it("accepts http(s) URLs and rejects junk", () => {
    assert.equal(
      normalizePhotoboothDesignsUrl("https://xpressdjs.com/photobooth-templates/"),
      "https://xpressdjs.com/photobooth-templates/",
    );
    assert.equal(normalizePhotoboothDesignsUrl("ftp://example.com"), null);
    assert.equal(normalizePhotoboothDesignsUrl("not a url"), null);
  });

  it("falls back to the default label when blank", () => {
    assert.equal(normalizePhotoboothDesignsLabel(""), DEFAULT_PHOTOBOOTH_DESIGNS_LABEL);
    assert.equal(normalizePhotoboothDesignsLabel("  Pick a design  "), "Pick a design");
  });
});

describe("photoboothDesignsUrlForStorage", () => {
  it("persists blank as empty string so the button can hide", () => {
    assert.deepEqual(photoboothDesignsUrlForStorage(""), { ok: true, value: "" });
    assert.deepEqual(photoboothDesignsUrlForStorage("   "), { ok: true, value: "" });
  });

  it("persists a normalized https URL", () => {
    assert.deepEqual(photoboothDesignsUrlForStorage("https://xpressdjs.com/photobooth-templates/"), {
      ok: true,
      value: "https://xpressdjs.com/photobooth-templates/",
    });
  });

  it("rejects invalid URLs", () => {
    assert.equal(photoboothDesignsUrlForStorage("nope").ok, false);
    assert.equal(photoboothDesignsUrlForStorage("ftp://x").ok, false);
  });
});

describe("resolvePhotoboothDesignsCta", () => {
  it("uses defaults when migration columns are missing", () => {
    assert.deepEqual(resolvePhotoboothDesignsCta({ columnsMissing: true, row: null }), {
      designsUrl: DEFAULT_PHOTOBOOTH_DESIGNS_URL,
      designsLabel: DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
    });
  });

  it("uses defaults when the settings row is missing", () => {
    assert.deepEqual(resolvePhotoboothDesignsCta({ columnsMissing: false, row: null }), {
      designsUrl: DEFAULT_PHOTOBOOTH_DESIGNS_URL,
      designsLabel: DEFAULT_PHOTOBOOTH_DESIGNS_LABEL,
    });
  });

  it("treats null URL as unset → default button", () => {
    assert.deepEqual(
      resolvePhotoboothDesignsCta({
        columnsMissing: false,
        row: { photobooth_designs_url: null, photobooth_designs_label: null },
      }),
      { designsUrl: DEFAULT_PHOTOBOOTH_DESIGNS_URL, designsLabel: DEFAULT_PHOTOBOOTH_DESIGNS_LABEL },
    );
  });

  it("hides the button when URL is an empty string", () => {
    const r = resolvePhotoboothDesignsCta({
      columnsMissing: false,
      row: { photobooth_designs_url: "", photobooth_designs_label: "Browse designs" },
    });
    assert.equal(r.designsUrl, null);
    assert.equal(r.designsLabel, "Browse designs");
  });

  it("hides the button when URL is whitespace-only", () => {
    assert.equal(
      resolvePhotoboothDesignsCta({
        columnsMissing: false,
        row: { photobooth_designs_url: "  ", photobooth_designs_label: null },
      }).designsUrl,
      null,
    );
  });

  it("returns a custom staff URL and label", () => {
    assert.deepEqual(
      resolvePhotoboothDesignsCta({
        columnsMissing: false,
        row: {
          photobooth_designs_url: "https://xpressdjs.com/custom/",
          photobooth_designs_label: "See our designs",
        },
      }),
      { designsUrl: "https://xpressdjs.com/custom/", designsLabel: "See our designs" },
    );
  });
});

describe("isPhotoboothDesignsColumnMissing", () => {
  it("detects PostgREST column errors", () => {
    assert.equal(isPhotoboothDesignsColumnMissing({ code: "PGRST204", message: "x" }), true);
    assert.equal(
      isPhotoboothDesignsColumnMissing({ message: "column photobooth_designs_url does not exist" }),
      true,
    );
    assert.equal(isPhotoboothDesignsColumnMissing({ message: "permission denied" }), false);
    assert.equal(isPhotoboothDesignsColumnMissing(null), false);
  });
});
