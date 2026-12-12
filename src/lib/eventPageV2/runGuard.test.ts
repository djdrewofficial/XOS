import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRunGuard } from "./runGuard.ts";

describe("run guard (no double send)", () => {
  it("drops a second run while the first is in flight", async () => {
    const guard = createRunGuard();
    let sends = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = guard.run(async () => {
      sends++;
      await gate;
    });
    // a double click lands before the first server call returns
    const second = await guard.run(async () => {
      sends++;
    });
    assert.equal(second.ran, false);
    assert.equal(guard.busy, true);
    release();
    assert.equal((await first).ran, true);
    assert.equal(sends, 1);
    assert.equal(guard.busy, false);
  });

  it("allows a new run after the previous one finished or failed", async () => {
    const guard = createRunGuard();
    await assert.rejects(
      guard.run(async () => {
        throw new Error("boom");
      }),
    );
    assert.equal(guard.busy, false);
    const again = await guard.run(async () => 7);
    assert.deepEqual(again, { ran: true, value: 7 });
  });
});
