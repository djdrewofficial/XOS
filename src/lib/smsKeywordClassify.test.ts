import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifySmsKeyword, foldSmsText } from "./smsKeywordClassify.ts";

describe("classifySmsKeyword — opt out", () => {
  for (const body of [
    "STOP",
    "stop",
    "Stop!",
    "STOPALL",
    "UNSUBSCRIBE",
    "CANCEL",
    "END",
    "QUIT",
    "OPTOUT",
    "OPT-OUT",
    "BAJA",
    "baja.",
    "Please stop texting me",
    "please stop texting me!",
    "Remove me from your list",
    "No me manden más mensajes",
    "no me manden mas mensajes",
    "No quiero recibir más textos",
    "NO QUIERO RECIBIR MAS TEXTOS",
  ]) {
    it(`opts out on ${JSON.stringify(body)}`, () => {
      assert.equal(classifySmsKeyword(body), "stop");
    });
  }
});

describe("classifySmsKeyword — explicit resubscribe only", () => {
  for (const body of ["START", "start", "Start!", "UNSTOP", "unstop.", "  START  "]) {
    it(`starts on ${JSON.stringify(body)}`, () => {
      assert.equal(classifySmsKeyword(body), "start");
    });
  }
});

describe("classifySmsKeyword — no consent change (false positives)", () => {
  for (const body of [
    "Start time is 6 PM",
    "Start with cocktail hour",
    "Cancel my consultation",
    "YES",
    "Sí",
    "Si",
    "yes please",
    "Stop by at 5",
    "Please stop by the venue",
    "SUBSCRIBE",
    "OPTIN",
    "I want to start planning",
    "",
    null,
    undefined,
  ]) {
    it(`unchanged for ${JSON.stringify(body)}`, () => {
      assert.equal(classifySmsKeyword(body as string | null | undefined), null);
    });
  }
});

describe("classifySmsKeyword — ambiguous hold", () => {
  for (const body of ["too many texts", "demasiados mensajes", "please text less", "Text me less"]) {
    it(`holds on ${JSON.stringify(body)}`, () => {
      assert.equal(classifySmsKeyword(body), "hold");
    });
  }
});

describe("classifySmsKeyword — Codex NL regressions (apostrophe / polite / negation)", () => {
  it('opts out on straight-apostrophe "Don\'t text me"', () => {
    assert.equal(classifySmsKeyword("Don't text me"), "stop");
  });
  it("opts out on curly-apostrophe Don’t text me", () => {
    assert.equal(classifySmsKeyword("Don’t text me"), "stop");
  });
  it('opts out on "Stop please"', () => {
    assert.equal(classifySmsKeyword("Stop please"), "stop");
  });
  it('holds on "Text me less" without treating it as STOP', () => {
    assert.equal(classifySmsKeyword("Text me less"), "hold");
  });
  it('does NOT opt out on "Don\'t stop texting me" — hold if uncertain', () => {
    assert.equal(classifySmsKeyword("Don't stop texting me"), "hold");
  });
  it('does NOT opt out on curly "Don’t stop texting me"', () => {
    assert.equal(classifySmsKeyword("Don’t stop texting me"), "hold");
  });
  it('does NOT opt out on "Do not stop texting me"', () => {
    assert.equal(classifySmsKeyword("Do not stop texting me"), "hold");
  });
});

describe("foldSmsText", () => {
  it("strips accents", () => {
    assert.equal(foldSmsText("más"), "MAS");
    assert.equal(foldSmsText("Sí"), "SI");
  });
});
