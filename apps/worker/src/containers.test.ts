import { expect, it } from "vitest";
import { joinLogFrames } from "./containers.ts";

const frame = (stream: 1 | 2, content: Buffer) => {
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(content.length, 4);
  return Buffer.concat([header, content]);
};

it("joins Docker's log pieces, even when one splits a character", () => {
  const euro = Buffer.from("€");
  const output = Buffer.concat([
    frame(1, Buffer.from("out\n")),
    frame(2, Buffer.from("err ")),
    frame(2, euro.subarray(0, 1)),
    frame(2, euro.subarray(1)),
  ]);
  expect(joinLogFrames(output)).toBe("out\nerr €");
  expect(joinLogFrames(Buffer.alloc(0))).toBe("");
});
