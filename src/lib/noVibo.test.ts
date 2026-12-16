import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  XPRESS_ANDROID_PLAY_STORE_URL,
  XPRESS_IOS_APP_STORE_URL,
  storeCtaForDevice,
} from "./clientAppStores.ts";
import {
  inviteMessage,
  joinCodeEmailSection,
  placeAppStoreLink,
  placePlayStoreLink,
} from "./eventAccess.ts";
import { SEND_APP_DEMO_EMAIL, SEND_APP_DEMO_SMS } from "./demoModeCopy.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

const CLIENT_FACING_SOURCES = [
  "src/app/start/[token]/page.tsx",
  "src/app/j/[token]/page.tsx",
  "src/app/j/[token]/GetTheAppButton.tsx",
  "src/app/j/[token]/CopyLinkButton.tsx",
  "src/components/StoreDownload.tsx",
  "src/components/PartnerInvite.tsx",
  "src/lib/clientAppStores.ts",
];

const VIBO_RE = /vibo/i;
const XOS_WORD_RE = /\bXOS\b/;

/** Strip the legacy journey_settings column name so the guard can ban other Vibo copy. */
function withoutLegacyColumnNames(src: string): string {
  return src.replace(/\bvibo_intro\b/g, "INTRO_COL");
}

describe("no Vibo / no XOS in client-facing surfaces", () => {
  it("client-facing modules contain no Vibo or XOS wording", () => {
    for (const rel of CLIENT_FACING_SOURCES) {
      const src = withoutLegacyColumnNames(readFileSync(join(root, rel), "utf8"));
      assert.doesNotMatch(src, VIBO_RE, rel);
      assert.doesNotMatch(src, XOS_WORD_RE, rel);
    }
  });

  it("start page copy names the Xpress DJs App and both store URLs", () => {
    const page = readFileSync(join(root, "src/app/start/[token]/page.tsx"), "utf8");
    assert.match(page, /Xpress DJs App/);
    assert.match(page, /Open your event in the app/);
    assert.match(page, /Plan on the web/);
    assert.match(page, /StoreDownload/);
    assert.match(page, /PartnerInvite/);
    assert.match(page, /joinLinkTagValues/);
    assert.doesNotMatch(withoutLegacyColumnNames(page), /vibo_video|vimeo|Join your event in Vibo/i);
    assert.equal(page.includes("\u2014"), false);
    const store = readFileSync(join(root, "src/components/StoreDownload.tsx"), "utf8");
    assert.match(store, /XPRESS_IOS_APP_STORE_URL/);
    assert.match(store, /XPRESS_ANDROID_PLAY_STORE_URL/);
  });

  it("/vibo/<token> permanently redirects to /start/<token>", () => {
    const page = readFileSync(join(root, "src/app/vibo/[token]/page.tsx"), "utf8");
    assert.match(page, /permanentRedirect/);
    assert.match(page, /\/start\/\$\{token\}/);
    assert.doesNotMatch(page, /ViboDownload|ViboInvite|Join your event in Vibo/);
  });

  it("middleware treats /start/ and /api/start/ as public", () => {
    const mw = readFileSync(join(root, "src/middleware.ts"), "utf8");
    assert.match(mw, /pathname\.startsWith\("\/start\/"\)/);
    assert.match(mw, /pathname\.startsWith\("\/api\/start\/"\)/);
    assert.match(mw, /pathname\.startsWith\("\/vibo\/"\)/);
  });

  it("offer / proposal / sign send clients to /start (not /vibo)", () => {
    for (const rel of [
      "src/app/offer/[token]/page.tsx",
      "src/app/proposal/[token]/page.tsx",
      "src/app/sign/[token]/page.tsx",
      "src/app/sign/[token]/actions.ts",
    ]) {
      const src = readFileSync(join(root, rel), "utf8");
      assert.match(src, /\/start\//, rel);
      assert.doesNotMatch(src, /\/vibo\//, rel);
    }
    // /welcome keeps /vibo/<token> so PR #131 is untouched; redirect covers it.
    const welcome = readFileSync(join(root, "src/app/welcome/[token]/page.tsx"), "utf8");
    assert.match(welcome, /\/vibo\/\$\{token\}/);
  });

  it("device store CTAs always return live App Store and Play links", () => {
    assert.equal(storeCtaForDevice("ios").url, XPRESS_IOS_APP_STORE_URL);
    assert.equal(storeCtaForDevice("android").url, XPRESS_ANDROID_PLAY_STORE_URL);
    assert.equal(storeCtaForDevice("desktop").url, XPRESS_IOS_APP_STORE_URL);
  });

  it("generated client invites and join-code emails name Xpress DJs App with no Vibo/XOS", () => {
    const invite = inviteMessage({
      inviter: "Alex",
      eventName: "Alex & Jordan",
      url: XPRESS_IOS_APP_STORE_URL,
      joinUrl: "https://xos.xpressdjs.com/j/sampleHostToken000000",
      channel: "email",
      lang: "en",
    });
    for (const text of [invite.sms, invite.subject, invite.html]) {
      assert.match(text, /Xpress DJs App/);
      assert.doesNotMatch(text, VIBO_RE);
      assert.doesNotMatch(text, XOS_WORD_RE);
    }
    assert.match(invite.html, new RegExp(XPRESS_IOS_APP_STORE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    const section = joinCodeEmailSection({
      code: "K7NPM4QX",
      eventName: "Alex & Jordan",
      expiresAt: Date.now() + 90 * 24 * 60 * 60 * 1000,
      timeZone: "America/New_York",
      url: XPRESS_IOS_APP_STORE_URL,
    });
    assert.match(section.html, /Xpress DJs App/);
    assert.doesNotMatch(section.html, VIBO_RE);
    assert.doesNotMatch(section.html, XOS_WORD_RE);
  });

  it("accounts client invite copy uses Xpress DJs App and both store URLs", () => {
    const accounts = readFileSync(join(root, "src/lib/accounts.ts"), "utf8");
    assert.match(accounts, /Get the Xpress DJs App to plan your event/);
    assert.match(accounts, /XPRESS_IOS_APP_STORE_URL/);
    assert.match(accounts, /XPRESS_ANDROID_PLAY_STORE_URL/);
    assert.doesNotMatch(accounts, /join Vibo|Vibo event/i);
  });

  it("demo-mode client templates have no Vibo wording", () => {
    assert.doesNotMatch(SEND_APP_DEMO_EMAIL.bodyHtml, VIBO_RE);
    assert.doesNotMatch(SEND_APP_DEMO_EMAIL.bodyHtml, XOS_WORD_RE);
    assert.doesNotMatch(SEND_APP_DEMO_SMS.bodyHtml, VIBO_RE);
    assert.doesNotMatch(SEND_APP_DEMO_SMS.bodyHtml, XOS_WORD_RE);
  });

  it("partner invite texts the guest join link via Xpress DJs App marker", () => {
    const route = readFileSync(join(root, "src/app/api/start/invite/route.ts"), "utf8");
    assert.match(route, /PARTNER_INVITE_SMS_MARKER = "Xpress DJs App"/);
    assert.match(route, /joinLinkTagValues/);
    assert.match(route, /processSmsOutbox/);
    assert.doesNotMatch(route, /join Vibo|vibo_link/i);
    assert.equal(existsSync(join(root, "src/app/api/vibo/invite/route.ts")), false);
    assert.equal(existsSync(join(root, "src/components/ViboInvite.tsx")), false);
    assert.equal(existsSync(join(root, "src/components/ViboDownload.tsx")), false);
  });

  it("play_store_link merge tag is wired in TS and migration 00273", () => {
    assert.equal(
      placePlayStoreLink("Get Android: <play_store_link>", XPRESS_ANDROID_PLAY_STORE_URL),
      `Get Android: ${XPRESS_ANDROID_PLAY_STORE_URL}`,
    );
    assert.equal(
      placeAppStoreLink("Get iPhone: <app_store_link>", XPRESS_IOS_APP_STORE_URL),
      `Get iPhone: ${XPRESS_IOS_APP_STORE_URL}`,
    );
    const mig = readFileSync(join(root, "supabase/migrations/00273_play_store_link_merge_tag.sql"), "utf8");
    assert.match(mig, /play_store_link/);
    assert.match(mig, /merge_tags/);
    const editor = readFileSync(join(root, "src/components/RichTextEditor.tsx"), "utf8");
    assert.match(editor, /<play_store_link>/);
    const mailgun = readFileSync(join(root, "src/lib/mailgun.ts"), "utf8");
    assert.match(mailgun, /placePlayStoreLink/);
    assert.match(mailgun, /clientAppStores/);
    const hl = readFileSync(join(root, "src/lib/highlevel.ts"), "utf8");
    assert.match(hl, /placePlayStoreLink/);
    assert.match(hl, /clientAppStores/);
  });

  it("new events default planning_source to xos", () => {
    const create = readFileSync(join(root, "src/lib/eventCreate.ts"), "utf8");
    assert.match(create, /planning_source:\s*"xos"/);
  });

  it("journey settings no longer edit Vibo video/store URL fields", () => {
    const page = readFileSync(join(root, "src/app/(app)/settings/journey/page.tsx"), "utf8");
    const actions = readFileSync(join(root, "src/app/(app)/settings/journey/actions.ts"), "utf8");
    assert.match(page, /Planning Page/);
    assert.doesNotMatch(page, /Vibo Planning Page|Vimeo Video|iPhone Download URL|Android Download URL|Web App URL/);
    assert.match(actions, /vibo_intro/);
    assert.doesNotMatch(actions, /vibo_video_url|vibo_ios_url|vibo_android_url|vibo_web_url/);
  });
});
