import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const configDir = join(homedir(), ".config", "topratedseotools");
const maxPilotBytes = 1_048_576;

export async function readPrivateR2Pilot(bucket: string, path: string): Promise<Buffer | null> {
  if (!["turnitin-reports", "turnitin-source", "chatgpt-private-attachments"].includes(bucket)) return null;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;

  const objectKey = bucket + "/" + path;
  try {
    const manifest = JSON.parse(await readFile(join(configDir, "r2-pilot.json"), "utf8"));
    if (!Array.isArray(manifest) || !manifest.includes(objectKey)) return null;
    const config = await readFile(join(configDir, "r2.env"), "utf8");
    const read = (name: string) => config.split("\n").find((line) => line.startsWith(name + "="))?.slice(name.length + 1);
    const endpoint = read("R2_ENDPOINT");
    const accessKey = read("R2_ACCESS_KEY_ID");
    const secretKey = read("R2_SECRET_ACCESS_KEY");
    const bucketName = read("R2_BUCKET");
    if (!endpoint || !/^https:\/\/[a-z0-9]{32}\.r2\.cloudflarestorage\.com\/?$/.test(endpoint) ||
        bucketName !== "topratedseotools-private" ||
        !accessKey || !/^[a-z0-9]+$/i.test(accessKey) ||
        !secretKey || !/^[a-z0-9]+$/i.test(secretKey)) return null;

    const url = endpoint.replace(/\/$/, "") + "/" + bucketName + "/" +
      objectKey.split("/").map(encodeURIComponent).join("/");
    return await new Promise<Buffer | null>((resolve) => {
      const command = execFile("/usr/bin/curl", [
        "--disable", "--config", "-", "--fail", "--silent", "--max-time", "10",
        "--aws-sigv4", "aws:amz:auto:s3", "--max-filesize", String(maxPilotBytes), url,
      ], { encoding: "buffer", maxBuffer: maxPilotBytes, timeout: 11_000 },
      (error, stdout) => resolve(error ? null : stdout));
      command.stdin?.on("error", () => {});
      command.stdin?.end("user = " + JSON.stringify(accessKey + ":" + secretKey) + "\n");
    });
  } catch {
    return null;
  }
}

export function privateR2PilotDownloadUrl(bytes: Buffer) {
  return "data:application/octet-stream;base64," + bytes.toString("base64");
}
