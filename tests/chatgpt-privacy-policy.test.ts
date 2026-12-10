import assert from "node:assert/strict";
import {
  CHATGPT_PROTOCOL_HEADERS, ChatGptPrivacyPayloadError, chatGptPrivacyCsp,
  isChatGptTelemetryPath, sanitizeChatGptMetadata, sanitizeChatGptQuery,
  sanitizeChatGptRequestBody,
} from "../src/lib/chatgpt-privacy-policy";

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).buffer;
const decode = (v: ArrayBuffer | undefined) => JSON.parse(new TextDecoder().decode(v));
const prompt = { device_id: "keep-this-as-user-submitted-content", text: "Email me@example.test; timezone Africa/Lagos" };
const input = {
  device_id: "remove", user_agent: "remove", email: "remove", user_id: "remove",
  client_contextual_info: { screen_width: 1234, screen_height: 567 },
  messages: [{ author: { role: "user" }, content: prompt, metadata: {
    deviceId: "remove", clientEmail: "remove", attachments: [{ id: "file-123", name: "report.txt", size: 12 }],
  } }],
  conversation_id: "conversation-123", parent_message_id: "parent-123", model: "allowed-model",
};
const filtered = decode(sanitizeChatGptRequestBody(bytes(input), "application/json", "/backend-api/conversation"));
for (const key of ["device_id", "user_agent", "email", "user_id", "client_contextual_info"]) assert(!(key in filtered));
assert.deepEqual(filtered.messages[0].content, prompt, "Submitted prompt content must not be silently redacted");
assert.deepEqual(filtered.messages[0].metadata.attachments, input.messages[0].metadata.attachments);
assert.equal(filtered.messages[0].metadata.deviceId, undefined);
assert.equal(filtered.model, input.model); assert.equal(filtered.conversation_id, input.conversation_id);
const q = sanitizeChatGptQuery(new URL("https://chatgpt.com/x?ticket=a&Trst_Resume=b&device_id=c&device_id=d&email=e&conversation_id=chat&offset=4&sig=storage-signature"));
assert.equal(q.searchParams.get("device_id"), null); assert.equal(q.searchParams.get("email"), null);
assert.equal(q.searchParams.get("ticket"), null); assert.equal(q.searchParams.get("Trst_Resume"), null);
assert.equal(q.searchParams.get("conversation_id"), "chat"); assert.equal(q.searchParams.get("offset"), "4");
// Signed file URLs are kept out of this helper by the separate capability relay.
const malformed = new TextEncoder().encode("{invalid").buffer;
assert.throws(() => sanitizeChatGptRequestBody(malformed, "application/json", "/backend-api/conversation"), ChatGptPrivacyPayloadError);
const raw = new Uint8Array([0, 255, 128, 17]).buffer;
assert.equal(sanitizeChatGptRequestBody(raw, "application/octet-stream", "/backend-api/files"), raw, "File bytes must stay intact");
assert.equal(sanitizeChatGptRequestBody(raw, "multipart/form-data; boundary=x", "/backend-api/files"), raw);
assert.equal(sanitizeChatGptRequestBody(malformed, "application/json", "/backend-api/sentinel/chat-requirements"), malformed, "Provider verification payload must stay intact");
const form = new TextEncoder().encode("device_id=remove&prompt=keep&email=remove").buffer;
assert.equal(new TextDecoder().decode(sanitizeChatGptRequestBody(form, "application/x-www-form-urlencoded", "/backend-api/x")), "prompt=keep");
for (const path of ["/ces/v1/telemetry/intake", "/backend-api/telemetry", "/backend-anon/client-events"]) assert(isChatGptTelemetryPath(path));
for (const path of ["/backend-api/sentinel/chat-requirements", "/backend-api/conversation", "/backend-api/files", "/backend-api/telemetry-models"]) assert(!isChatGptTelemetryPath(path));
for (const name of ["oai-device-id", "oai-audit-user-id", "x-openai-fingerprint", "oai-session-id", "oai-language"]) assert(!CHATGPT_PROTOCOL_HEADERS.has(name));
for (const name of ["authorization", "oai-client-version", "openai-sentinel-proof-token", "openai-sentinel-turnstile-token", "openai-sentinel-chat-requirements-prepare-token"]) assert(CHATGPT_PROTOCOL_HEADERS.has(name));
const pollution = JSON.parse('{"__proto__":{"polluted":true},"metadata":{"device_id":"remove"},"prompt":"keep"}');
sanitizeChatGptMetadata(pollution); assert.equal(({} as any).polluted, undefined);
assert(chatGptPrivacyCsp().includes("connect-src 'self'"));
assert(!chatGptPrivacyCsp().includes("https:"));
console.log("chatgpt privacy payload/query/header/content checks passed");
