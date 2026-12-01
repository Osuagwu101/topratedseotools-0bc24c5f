import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";

const purpose = "topratedseotools:writehuman:session-json:v1";

export function encryptWriteHumanSession(value: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Enter valid session JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || !Object.keys(parsed).length) {
    throw new Error("Enter a non-empty session JSON object or array.");
  }
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("WriteHuman session encryption is unavailable.");
  const key = Buffer.from(hkdfSync("sha256", secret, "topratedseotools", purpose, 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return JSON.stringify({
    v: 1,
    alg: "A256GCM",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ct: ciphertext.toString("base64"),
  });
}
