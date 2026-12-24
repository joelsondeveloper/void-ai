import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/** A device with a passkey, in software: what a phone or Windows Hello answers, with every part open to tampering. */
export interface Ceremony {
  origin: string; host: string; challenge: string;
  /** User verification (fingerprint, PIN). Default: done. */
  verified?: boolean;
  counter?: number;
  synced?: boolean;
  type?: string;
}

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest();

function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([major << 5 | value]);
  if (value < 256) return Buffer.from([major << 5 | 24, value]);
  return Buffer.from([major << 5 | 25, value >> 8, value & 255]);
}
/** The little of CBOR that an attestation without proof of the device needs. */
function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  if (typeof value === "number") return value < 0 ? head(1, -1 - value) : head(0, value);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item as Buffer)])]);
}

export class Authenticator {
  readonly id = randomBytes(32).toString("base64url");
  private readonly privateKey: KeyObject;
  private readonly cose: Buffer;

  constructor(kind: "ES256" | "RS256" = "ES256") {
    if (kind === "ES256") {
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const { x, y } = publicKey.export({ format: "jwk" });
      this.privateKey = privateKey;
      this.cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")]]));
    } else {
      const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const { n, e } = publicKey.export({ format: "jwk" });
      this.privateKey = privateKey;
      this.cose = cbor(new Map<number, unknown>([[1, 3], [3, -257], [-1, Buffer.from(n!, "base64url")], [-2, Buffer.from(e!, "base64url")]]));
    }
  }

  private parts({ origin, host, challenge, verified = true, counter = 0, synced = false, type }: Ceremony, created: boolean) {
    const client = Buffer.from(JSON.stringify({ type: type ?? (created ? "webauthn.create" : "webauthn.get"), challenge, origin, crossOrigin: false }));
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    const flags = 0x01 | (verified ? 0x04 : 0) | (synced ? 0x18 : 0) | (created ? 0x40 : 0);
    return { client, data: Buffer.concat([sha256(host), Buffer.from([flags]), count]) };
  }

  create(ceremony: Ceremony) {
    const { client, data } = this.parts(ceremony, true);
    const id = Buffer.from(this.id, "base64url");
    const authData = Buffer.concat([data, Buffer.alloc(16), Buffer.from([0, id.length]), id, this.cose]);
    return { id: this.id, rawId: this.id, type: "public-key", clientExtensionResults: {}, response: {
      clientDataJSON: client.toString("base64url"), transports: ["internal", "inventado"],
      attestationObject: cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]])).toString("base64url") } };
  }

  get(ceremony: Ceremony) {
    const { client, data } = this.parts(ceremony, false);
    return { id: this.id, rawId: this.id, type: "public-key", clientExtensionResults: {}, response: {
      clientDataJSON: client.toString("base64url"), authenticatorData: data.toString("base64url"),
      signature: sign("sha256", Buffer.concat([data, sha256(client)]), this.privateKey).toString("base64url") } };
  }
}
