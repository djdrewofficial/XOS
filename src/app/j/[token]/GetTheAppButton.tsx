"use client";

import { useState } from "react";
import { copyTextToClipboardSync } from "@/lib/payLink";

const NOTE =
  "Link copied. After installing, open the app and tap Paste to join your event.";

const REDIRECT_MS = 700;

/** "Get the app" control: copy the full join URL during the tap (Safari-safe),
    show a short note, then open the store listing. */
export default function GetTheAppButton({
  storeUrl,
  joinUrl,
  label,
}: {
  storeUrl: string;
  joinUrl: string;
  label: string;
}) {
  const [noteVisible, setNoteVisible] = useState(false);

  return (
    <>
      <button
        type="button"
        className="join-outline"
        style={{
          display: "block",
          width: "100%",
          marginTop: 8,
          padding: "12px 18px",
          background: "#ffffff",
          border: "1.5px solid #4b328e",
          borderRadius: 8,
          color: "#4b328e",
          fontSize: 15,
          lineHeight: "22px",
          fontWeight: 700,
          textAlign: "center",
          cursor: "pointer",
          fontFamily: "inherit",
        }}
        onClick={() => {
          /* Sync copy first so Safari still has the user gesture, then best-effort
             Clipboard API without awaiting (navigation follows shortly). */
          copyTextToClipboardSync(joinUrl);
          if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(joinUrl).catch(() => {});
          }
          setNoteVisible(true);
          window.setTimeout(() => {
            window.location.assign(storeUrl);
          }, REDIRECT_MS);
        }}
      >
        {label}
      </button>
      {noteVisible ? (
        <p
          role="status"
          aria-live="polite"
          style={{
            margin: "10px 0 0",
            padding: "10px 12px",
            borderRadius: 8,
            background: "#f3eef9",
            border: "1px solid #e4dcf1",
            fontSize: 13,
            lineHeight: "20px",
            color: "#3a3150",
            textAlign: "center",
          }}
        >
          {NOTE}
        </p>
      ) : null}
    </>
  );
}
