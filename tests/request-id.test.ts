import test from "node:test";
import assert from "node:assert/strict";
import { newRequestID } from "../src/request-id.ts";
test("request ids work with HTTP browser crypto that has no randomUUID API", () => {
  const source = {
    getRandomValues<T extends ArrayBufferView | null>(array: T): T {
      if (array instanceof Uint8Array) array.fill(255);
      return array;
    },
  };
  assert.equal(newRequestID(source), "ffffffff-ffff-4fff-bfff-ffffffffffff");
  assert.notEqual(newRequestID(), newRequestID());
});
