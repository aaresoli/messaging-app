import { describe, expect, it } from "vitest";
import { decodeWire3 } from "./httpWire3";
import { W3_ACK_SUBTYPE, decodeW3Packet, encodeW3Ack, encodeW3Event } from "./socketBinaryParser";

const ID = "11111111-1111-4111-8111-111111111111";

describe("binary decoders check their bounds", () => {
  it("rejects truncated socket frames", () => {
    const frames = [
      encodeW3Event("mn", [ID, ID, [0, ID], "hello", 42])!,
      encodeW3Event("cu", [ID, ID, [0, ID], "hello", 42])!,
      encodeW3Event("pu", [[0, ID], 0, 42])!,
      encodeW3Ack(W3_ACK_SUBTYPE.CJ, 1, [1, 0, 42, [[0, ID]]]),
      encodeW3Ack(W3_ACK_SUBTYPE.MS, 1, [1, ID, 42]),
    ];
    for (const frame of frames) {
      expect(() => decodeW3Packet(frame)).not.toThrow();
      for (let end = 1; end < frame.length; end++) {
        expect(() => decodeW3Packet(frame.subarray(0, end))).toThrow();
      }
    }
  });

  it("rejects list sizes the data cannot hold", () => {
    const ack = encodeW3Ack(W3_ACK_SUBTYPE.CJ, 0, [1, 0, [[0, ""]]]).slice();
    ack[ack.length - 3] = 0x7f;
    expect(() => decodeW3Packet(ack)).toThrow("Invalid member count");
    for (const kind of [0x30, 0x31]) {
      expect(() => decodeWire3(Uint8Array.of(kind, 0, 0x7f))).toThrow("Truncated response");
    }
  });
});
