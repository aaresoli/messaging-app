import {
  Decoder as BaseDecoder,
  Encoder as BaseEncoder,
  PacketType,
  type Packet,
} from "socket.io-parser";

export const W3_MAGIC = 0xb3;

export const W3_PACKET_EVENT = 2;
export const W3_PACKET_ACK = 3;

export const W3_EVENT_CODE = {
  cj: 0,
  cl: 1,
  ts: 2,
  tp: 3,
  ms: 4,
  mn: 5,
  cu: 6,
  mr: 7,
  pu: 8,
  sn: 9,
} as const;

export const W3_CODE_EVENT = [
  "cj",
  "cl",
  "ts",
  "tp",
  "ms",
  "mn",
  "cu",
  "mr",
  "pu",
  "sn",
] as const;

export const W3_ACK_SUBTYPE = {
  CJ: 0,
  MS: 1,
  MR: 2,
} as const;

const W3_MARKER = Symbol.for("messaging.socket.w3");

export type W3TaggedPayload = {
  [W3_MARKER]:
    | { kind: "event"; event: string; payload: unknown }
    | { kind: "ack"; subtype: number; payload: unknown };
};

export const tagW3Event = (event: string, payload: unknown): W3TaggedPayload => ({
  [W3_MARKER]: { kind: "event", event, payload },
});

export const tagW3Ack = (subtype: number, payload: unknown): W3TaggedPayload => ({
  [W3_MARKER]: { kind: "ack", subtype, payload },
});

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64_UUID_RE = /^[A-Za-z0-9_-]{21}[AQgw]$/;
const B64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_REV = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_REV[B64_ALPHABET.charCodeAt(i)] = i;
}
const HEX = "0123456789abcdef";

function parseUuid16(val: string): Uint8Array | null {
  if (UUID_RE.test(val)) {
    const hex = val.replace(/-/g, "");
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  if (B64_UUID_RE.test(val)) {
    const out = new Uint8Array(16);
    let b = 0;
    for (let i = 0; i < 20; i += 4) {
      const n =
        (B64_REV[val.charCodeAt(i)] << 18) |
        (B64_REV[val.charCodeAt(i + 1)] << 12) |
        (B64_REV[val.charCodeAt(i + 2)] << 6) |
        B64_REV[val.charCodeAt(i + 3)];
      out[b++] = (n >>> 16) & 0xff;
      out[b++] = (n >>> 8) & 0xff;
      out[b++] = n & 0xff;
    }
    const c20 = B64_REV[val.charCodeAt(20)];
    const c21 = B64_REV[val.charCodeAt(21)];
    out[15] = ((c20 << 2) | (c21 >>> 4)) & 0xff;
    return out;
  }
  return null;
}

function formatUuid16(buf: Uint8Array, offset: number): string {
  let hex = "";
  for (let i = 0; i < 16; i++) {
    const byte = buf[offset + i];
    hex += HEX[byte >>> 4] + HEX[byte & 0x0f];
    if (i === 3 || i === 5 || i === 7 || i === 9) hex += "-";
  }
  return hex;
}

class BinWriter {
  private buf = Buffer.allocUnsafe(128);
  private pos = 0;

  private ensure(extra: number) {
    if (this.pos + extra <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < this.pos + extra) nextLen *= 2;
    const next = Buffer.allocUnsafe(nextLen);
    this.buf.copy(next, 0, 0, this.pos);
    this.buf = next;
  }

  u8(v: number) {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  bytes(src: Uint8Array) {
    this.ensure(src.length);
    this.buf.set(src, this.pos);
    this.pos += src.length;
  }

  uvarint(n: number) {
    let v = Math.floor(Math.max(0, n));
    while (v >= 128) {
      this.u8((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    this.u8(v);
  }

  svarint(n: number) {
    const zz = n >= 0 ? n * 2 : -n * 2 - 1;
    this.uvarint(zz);
  }

  str(s: string) {
    const utf8 = textEncoder.encode(s);
    this.uvarint(utf8.length);
    this.bytes(utf8);
  }

  id(s: string) {
    const uuid = parseUuid16(s);
    if (uuid) {
      this.u8(0x01);
      this.bytes(uuid);
      return;
    }
    if (!s) {
      this.u8(0x00);
      return;
    }
    const utf8 = textEncoder.encode(s);
    this.uvarint(utf8.length + 1);
    this.bytes(utf8);
  }

  optId(s: string | null | undefined) {
    if (!s) {
      this.u8(0x00);
      return;
    }
    this.id(s);
  }

  chatRef(ref: string | number) {
    if (typeof ref === "number") {
      this.uvarint(ref * 2);
      return;
    }
    const uuid = parseUuid16(ref);
    if (uuid) {
      this.u8(0x01);
      this.bytes(uuid);
      return;
    }
    const utf8 = textEncoder.encode(ref);
    this.uvarint(utf8.length * 2 + 3);
    this.bytes(utf8);
  }

  userRef(ref: number | [number, string] | string) {
    if (typeof ref === "number") {
      this.uvarint(ref * 4);
      return;
    }
    if (Array.isArray(ref)) {
      const uuid = parseUuid16(ref[1]);
      if (uuid) {
        this.uvarint(ref[0] * 4 + 1);
        this.bytes(uuid);
      } else {
        this.u8(0x03);
        this.uvarint(ref[0]);
        this.str(ref[1]);
      }
      return;
    }
    const uuid = parseUuid16(ref);
    if (uuid) {
      this.u8(0x02);
      this.bytes(uuid);
      return;
    }
    this.u8(0x07);
    this.str(ref);
  }

  finish(): Buffer {
    return this.buf.subarray(0, this.pos);
  }
}

class BinReader {
  pos = 0;

  constructor(private readonly buf: Uint8Array) {}

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  // Frames come from the network, so every read checks the bounds first.
  private take(length: number): number {
    if (!(length <= this.buf.length - this.pos)) throw new Error("Truncated frame");
    const start = this.pos;
    this.pos += length;
    return start;
  }

  private text(length: number): string {
    const start = this.take(length);
    return textDecoder.decode(this.buf.subarray(start, start + length));
  }

  u8(): number {
    return this.buf[this.take(1)];
  }

  uvarint(): number {
    let result = 0;
    let mul = 1;
    for (;;) {
      const byte = this.u8();
      result += (byte & 0x7f) * mul;
      if (result > Number.MAX_SAFE_INTEGER) throw new Error("Number too large");
      if ((byte & 0x80) === 0) return result;
      mul *= 128;
      if (mul > Number.MAX_SAFE_INTEGER) throw new Error("Number too long");
    }
  }

  svarint(): number {
    const zz = this.uvarint();
    return zz % 2 === 0 ? zz / 2 : -((zz + 1) / 2);
  }

  str(): string {
    return this.text(this.uvarint());
  }

  id(): string {
    const tag = this.uvarint();
    if (tag === 0) return "";
    if (tag === 1) {
      const uuid = formatUuid16(this.buf, this.take(16));
      return uuid;
    }
    return this.text(tag - 1);
  }

  chatRef(): string | number {
    const tag = this.uvarint();
    if (tag % 2 === 0) return tag / 2;
    if (tag === 1) {
      const uuid = formatUuid16(this.buf, this.take(16));
      return uuid;
    }
    return this.text((tag - 3) / 2);
  }

  userRef(): number | [number, string] | string {
    const tag = this.uvarint();
    const kind = tag % 4;
    if (kind === 0) return tag / 4;
    if (kind === 1) {
      const alias = Math.floor(tag / 4);
      const uuid = formatUuid16(this.buf, this.take(16));
      return [alias, uuid];
    }
    if (tag === 2) {
      const uuid = formatUuid16(this.buf, this.take(16));
      return uuid;
    }
    if (tag === 3) {
      const alias = this.uvarint();
      return [alias, this.str()];
    }
    if (tag !== 7) throw new Error("Invalid user reference");
    return this.str();
  }
}

export function isW3EventName(event: string): event is keyof typeof W3_EVENT_CODE {
  return Object.prototype.hasOwnProperty.call(W3_EVENT_CODE, event);
}

export function encodeW3Event(
  event: string,
  payload: unknown,
  ackId?: number,
): Buffer | null {
  if (!isW3EventName(event)) return null;
  const code = W3_EVENT_CODE[event];
  const w = new BinWriter();
  w.u8(W3_MAGIC);
  const hasAck = ackId !== undefined && ackId !== null;
  w.u8(((code & 0x0f) << 4) | (hasAck ? 0x08 : 0) | W3_PACKET_EVENT);
  if (hasAck) w.uvarint(ackId);

  switch (event) {
    case "cj":
    case "cl": {
      const chatRef = Array.isArray(payload) ? payload[0] : payload;
      w.chatRef(chatRef as string | number);
      break;
    }
    case "ts":
    case "tp": {
      if (Array.isArray(payload)) {
        w.chatRef(payload[0] as string | number);
        if (payload.length > 1) {
          w.userRef(payload[1] as number | [number, string] | string);
        }
      } else {
        w.chatRef(payload as string | number);
      }
      break;
    }
    case "ms": {
      const tuple = payload as [string | number, string, string?];
      w.chatRef(tuple[0]);
      w.str(tuple[1]);
      w.optId(tuple[2]);
      break;
    }
    case "mr": {
      if (Array.isArray(payload)) {
        w.chatRef(payload[0] as string | number);
        if (payload.length >= 3) {
          w.userRef(payload[1] as number | [number, string] | string);
          w.svarint(payload[2] as number);
        }
      } else {
        w.chatRef(payload as string | number);
      }
      break;
    }
    case "mn": {
      const t = payload as [
        string,
        string | number,
        number | [number, string] | string,
        string,
        number,
        number?,
        (string | null)?,
        [string, (string | null)?, (number | null)?]?,
      ];
      const flags = t[5] ?? 0;
      const hasClientMsg = Boolean(t[6]);
      const hasMedia = Boolean(t[7]);
      w.u8((flags & 0x3f) | (hasClientMsg ? 0x40 : 0) | (hasMedia ? 0x80 : 0));
      w.id(t[0]);
      w.chatRef(t[1]);
      w.userRef(t[2]);
      w.str(t[3]);
      w.svarint(t[4]);
      if (hasClientMsg) w.id(t[6] as string);
      if (hasMedia && t[7]) {
        const m = t[7];
        const mFlags =
          (m[1] !== undefined && m[1] !== null ? 0x01 : 0) |
          (m[2] !== undefined && m[2] !== null ? 0x02 : 0);
        w.u8(mFlags);
        w.str(m[0]);
        if (mFlags & 0x01) w.str(m[1] as string);
        if (mFlags & 0x02) w.uvarint(m[2] as number);
      }
      break;
    }
    case "cu": {
      const t = payload as [
        string | number,
        string,
        number | [number, string] | string,
        string,
        number,
        number?,
        [string, (string | null)?, (number | null)?]?,
      ];
      const flags = t[5] ?? 0;
      const hasMedia = Boolean(t[6]);
      w.u8((flags & 0x3f) | (hasMedia ? 0x80 : 0));
      w.chatRef(t[0]);
      w.id(t[1]);
      w.userRef(t[2]);
      w.str(t[3]);
      w.svarint(t[4]);
      if (hasMedia && t[6]) {
        const m = t[6];
        const mFlags =
          (m[1] !== undefined && m[1] !== null ? 0x01 : 0) |
          (m[2] !== undefined && m[2] !== null ? 0x02 : 0);
        w.u8(mFlags);
        w.str(m[0]);
        if (mFlags & 0x01) w.str(m[1] as string);
        if (mFlags & 0x02) w.uvarint(m[2] as number);
      }
      break;
    }
    case "pu": {
      const t = payload as
        | [number | [number, string] | string, 1]
        | [number | [number, string] | string, 0, number];
      w.userRef(t[0]);
      w.u8(t[1]);
      if (t[1] === 0) w.svarint(t[2]);
      break;
    }
    case "sn": {
      w.str(typeof payload === "string" ? payload : "");
      break;
    }
  }

  return w.finish();
}

export function encodeW3Ack(
  subtype: number,
  ackId: number,
  payload: unknown,
): Buffer {
  const w = new BinWriter();
  w.u8(W3_MAGIC);
  w.u8(((subtype & 0x0f) << 4) | 0x08 | W3_PACKET_ACK);
  w.uvarint(ackId);
  const arr = Array.isArray(payload) ? payload : [0];
  const ok = arr[0] === 1;

  if (subtype === W3_ACK_SUBTYPE.CJ) {
    if (!ok) {
      w.u8(0);
      w.str(typeof arr[1] === "string" ? arr[1] : "");
      return w.finish();
    }
    let hasT0 = false;
    let t0Ms = 0;
    let members: Array<[number, string]> | undefined;
    if (typeof arr[2] === "number") {
      hasT0 = true;
      t0Ms = arr[2];
      if (Array.isArray(arr[3])) members = arr[3] as Array<[number, string]>;
    } else if (Array.isArray(arr[2])) {
      members = arr[2] as Array<[number, string]>;
    }
    const hasMembers = Boolean(members && members.length > 0);
    w.u8(0x01 | (hasT0 ? 0x02 : 0) | (hasMembers ? 0x04 : 0));
    w.uvarint(arr[1] as number);
    if (hasT0) w.uvarint(t0Ms);
    if (hasMembers && members) {
      w.uvarint(members.length);
      for (const [alias, uid] of members) {
        w.uvarint(alias);
        w.id(uid);
      }
    }
    return w.finish();
  }

  if (subtype === W3_ACK_SUBTYPE.MS) {
    if (!ok) {
      w.u8(0);
      w.str(typeof arr[1] === "string" ? arr[1] : "Message failed");
      return w.finish();
    }
    const statusIdx = typeof arr[3] === "number" ? arr[3] : 0;
    w.u8(0x01 | ((statusIdx & 0x07) << 1));
    w.id(arr[1] as string);
    w.svarint(arr[2] as number);
    return w.finish();
  }

  if (!ok) {
    w.u8(0);
    return w.finish();
  }
  w.u8(0x01);
  w.svarint(arr[1] as number);
  return w.finish();
}

// The only events a client may send. Acknowledgements and the rest come from the server.
const CLIENT_EVENTS: ReadonlySet<string> = new Set(["cj", "cl", "ts", "tp", "ms", "mr"]);

export function decodeClientW3Packet(bytes: Uint8Array): Packet {
  const head = bytes[1] ?? 0;
  if ((head & 0x07) !== W3_PACKET_EVENT || !CLIENT_EVENTS.has(W3_CODE_EVENT[head >>> 4])) {
    throw new Error("Packet not allowed from a client");
  }
  return decodeW3Packet(bytes);
}

export function decodeW3Packet(bytes: Uint8Array): Packet {
  const r = new BinReader(bytes);
  const magic = r.u8();
  if (magic !== W3_MAGIC) throw new Error("Invalid w3 magic byte");
  const head = r.u8();
  const packetType = head & 0x07;
  const hasAck = (head & 0x08) !== 0;
  const code = (head >>> 4) & 0x0f;
  if (packetType !== W3_PACKET_EVENT && packetType !== W3_PACKET_ACK) {
    throw new Error("Unknown w3 packet type");
  }
  const ackId = hasAck ? r.uvarint() : undefined;

  if (packetType === W3_PACKET_ACK) {
    const flags = r.u8();
    const ok = (flags & 0x01) !== 0;
    if (code === W3_ACK_SUBTYPE.CJ) {
      if (!ok) {
        const msg = r.remaining > 0 ? r.str() : undefined;
        return {
          type: PacketType.ACK,
          nsp: "/",
          id: ackId ?? 0,
          data: [msg ? [0, msg] : [0]],
        };
      }
      const chatAlias = r.uvarint();
      const out: unknown[] = [1, chatAlias];
      if (flags & 0x02) out.push(r.uvarint());
      if (flags & 0x04) {
        const count = r.uvarint();
        // Each member takes at least two bytes.
        if (count * 2 > r.remaining) throw new Error("Invalid member count");
        const members: Array<[number, string]> = [];
        for (let i = 0; i < count; i++) {
          members.push([r.uvarint(), r.id()]);
        }
        out.push(members);
      }
      return { type: PacketType.ACK, nsp: "/", id: ackId ?? 0, data: [out] };
    }

    if (code === W3_ACK_SUBTYPE.MS) {
      if (!ok) {
        const msg = r.remaining > 0 ? r.str() : "Message failed";
        return { type: PacketType.ACK, nsp: "/", id: ackId ?? 0, data: [[0, msg]] };
      }
      const id = r.id();
      const tsVal = r.svarint();
      const statusIdx = (flags >>> 1) & 0x07;
      const out = statusIdx > 0 ? [1, id, tsVal, statusIdx] : [1, id, tsVal];
      return { type: PacketType.ACK, nsp: "/", id: ackId ?? 0, data: [out] };
    }

    if (!ok) return { type: PacketType.ACK, nsp: "/", id: ackId ?? 0, data: [[0]] };
    return {
      type: PacketType.ACK,
      nsp: "/",
      id: ackId ?? 0,
      data: [[1, r.svarint()]],
    };
  }

  const event = W3_CODE_EVENT[code];
  if (!event) throw new Error(`Unknown w3 event code ${code}`);

  let payload: unknown;
  switch (event) {
    case "cj":
      payload = [r.chatRef()];
      break;
    case "cl":
      payload = r.chatRef();
      break;
    case "ts":
    case "tp": {
      const chatRef = r.chatRef();
      payload = r.remaining > 0 ? [chatRef, r.userRef()] : chatRef;
      break;
    }
    case "ms": {
      const chatRef = r.chatRef();
      const content = r.str();
      const clientMsgId = r.id();
      payload = clientMsgId ? [chatRef, content, clientMsgId] : [chatRef, content];
      break;
    }
    case "mr": {
      const chatRef = r.chatRef();
      payload =
        r.remaining > 0 ? [chatRef, r.userRef(), r.svarint()] : chatRef;
      break;
    }
    case "mn": {
      const b = r.u8();
      const flags = b & 0x3f;
      const hasClientMsg = (b & 0x40) !== 0;
      const hasMedia = (b & 0x80) !== 0;
      const id = r.id();
      const chatRef = r.chatRef();
      const senderRef = r.userRef();
      const content = r.str();
      const tsVal = r.svarint();
      const clientMsg = hasClientMsg ? r.id() : null;
      let media: unknown = undefined;
      if (hasMedia) {
        const mf = r.u8();
        const url = r.str();
        const mime = mf & 0x01 ? r.str() : null;
        const size = mf & 0x02 ? r.uvarint() : null;
        media = size !== null ? [url, mime, size] : mime !== null ? [url, mime] : [url];
      }
      if (media) {
        payload = [id, chatRef, senderRef, content, tsVal, flags, clientMsg, media];
      } else if (clientMsg) {
        payload = [id, chatRef, senderRef, content, tsVal, flags, clientMsg];
      } else if (flags !== 0) {
        payload = [id, chatRef, senderRef, content, tsVal, flags];
      } else {
        payload = [id, chatRef, senderRef, content, tsVal];
      }
      break;
    }
    case "cu": {
      const b = r.u8();
      const flags = b & 0x3f;
      const hasMedia = (b & 0x80) !== 0;
      const chatRef = r.chatRef();
      const id = r.id();
      const senderRef = r.userRef();
      const content = r.str();
      const tsVal = r.svarint();
      let media: unknown = undefined;
      if (hasMedia) {
        const mf = r.u8();
        const url = r.str();
        const mime = mf & 0x01 ? r.str() : null;
        const size = mf & 0x02 ? r.uvarint() : null;
        media = size !== null ? [url, mime, size] : mime !== null ? [url, mime] : [url];
      }
      if (media) {
        payload = [chatRef, id, senderRef, content, tsVal, flags, media];
      } else if (flags !== 0) {
        payload = [chatRef, id, senderRef, content, tsVal, flags];
      } else {
        payload = [chatRef, id, senderRef, content, tsVal];
      }
      break;
    }
    case "pu": {
      const userRef = r.userRef();
      const online = r.u8();
      payload = online === 1 ? [userRef, 1] : [userRef, 0, r.svarint()];
      break;
    }
    case "sn":
      payload = r.str();
      break;
  }

  return ackId !== undefined
    ? { type: PacketType.EVENT, nsp: "/", id: ackId, data: [event, payload] }
    : { type: PacketType.EVENT, nsp: "/", data: [event, payload] };
}

const toUint8Array = (obj: unknown): Uint8Array | null => {
  if (obj instanceof Uint8Array) return obj;
  if (obj instanceof ArrayBuffer) return new Uint8Array(obj);
  if (ArrayBuffer.isView(obj)) {
    return new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength);
  }
  return null;
};

function makeEncoder(autoEncodeClientEvents: boolean) {
  return class HybridEncoder extends BaseEncoder {
    override encode(packet: Packet) {
      if (packet.type === PacketType.EVENT && Array.isArray(packet.data)) {
        const event = packet.data[0];
        const arg = packet.data[1];
        const tagged =
          arg && typeof arg === "object"
            ? (arg as Partial<W3TaggedPayload>)[W3_MARKER]
            : undefined;
        if (tagged?.kind === "event") {
          const encoded = encodeW3Event(tagged.event, tagged.payload, packet.id);
          if (encoded) return [encoded];
        }
        if (
          autoEncodeClientEvents &&
          typeof event === "string" &&
          isW3EventName(event)
        ) {
          const encoded = encodeW3Event(event, arg, packet.id);
          if (encoded) return [encoded];
        }
      }

      if (
        packet.type === PacketType.ACK &&
        Array.isArray(packet.data) &&
        packet.id != null
      ) {
        const arg = packet.data[0];
        const tagged =
          arg && typeof arg === "object"
            ? (arg as Partial<W3TaggedPayload>)[W3_MARKER]
            : undefined;
        if (tagged?.kind === "ack") {
          return [encodeW3Ack(tagged.subtype, packet.id, tagged.payload)];
        }
      }

      return super.encode(packet);
    }
  };
}

// A decode error thrown from add() makes Socket.IO close that one connection.
function makeDecoder(decode: (bytes: Uint8Array) => Packet) {
  return class HybridDecoder extends BaseDecoder {
    override add(obj: unknown) {
      const bytes = toUint8Array(obj);
      if (bytes && bytes.length >= 2 && bytes[0] === W3_MAGIC) {
        super.emitReserved("decoded", decode(bytes));
        return;
      }
      super.add(obj);
    }
  };
}

export const parser = {
  protocol: 5,
  Encoder: makeEncoder(false),
  Decoder: makeDecoder(decodeClientW3Packet),
};

export const hybridSocketParser = {
  protocol: 5,
  Encoder: makeEncoder(true),
  Decoder: makeDecoder(decodeW3Packet),
};
