import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_LIMITS } from "./mcp/protocol.ts";
import { clampMcpLimitInput, limitsFromSettings } from "./mcp/limits.ts";

describe("mcp rate limit settings", () => {
  it("falls back to defaults and clamps out-of-range values", () => {
    assert.deepEqual(limitsFromSettings(null), DEFAULT_LIMITS);
    const clamped = limitsFromSettings({
      mcp_read_per_minute: 5,
      mcp_write_per_minute: 9000,
      mcp_execute_per_minute: 1,
      mcp_authfail_per_ip: 999,
    });
    assert.equal(clamped.perTokenRead, 60);
    assert.equal(clamped.perToken, 500);
    assert.equal(clamped.perExecute, 5);
    assert.equal(clamped.authFailsPerIp, 200);

    const saved = clampMcpLimitInput({
      read: "600",
      write: "120",
      execute: "20",
      authfail: "30",
    });
    assert.equal(saved.mcp_read_per_minute, 600);
    assert.equal(saved.mcp_write_per_minute, 120);
    assert.equal(saved.mcp_execute_per_minute, 20);
    assert.equal(saved.mcp_authfail_per_ip, 30);
  });
});
