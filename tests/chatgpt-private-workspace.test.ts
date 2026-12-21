import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { requestChatGptReply } from "../src/lib/chatgpt-responses.server.ts";

test("the server controls the destination and sends approved content and settings only", async () => {
  const identity = "writer-name@example.test";
  const untrustedHistory = Object.assign({ role: "user" as const, text: "Earlier prompt" }, {
    email: identity, device_id: "writer-device", verification: "browser-sentinel",
  });
  const file = new File(["sample file contents"], `${identity}-personal.docx`, {
    type: "application/x-writer-browser-metadata",
  });
  let dispatched = false;
  const outbound: typeof fetch = async (url, options) => {
    dispatched = true;
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(options?.method, "POST");
    assert.equal(options?.redirect, "error");
    assert.deepEqual(Object.fromEntries(new Headers(options?.headers)), {
      authorization: "Bearer server-key",
      "content-type": "application/json",
    });
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(Object.keys(body).sort(), ["input", "max_output_tokens", "model", "store"]);
    assert.equal(body.store, false);
    assert.deepEqual(body.input, [
      { role: "user", content: "Earlier prompt" },
      { role: "assistant", content: "Earlier answer" },
      { role: "user", content: [
        { type: "input_text", text: "Review the file" },
        {
          type: "input_file",
          filename: "attachment.docx",
          file_data: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64," +
            Buffer.from("sample file contents").toString("base64"),
        },
      ] },
    ]);
    return Response.json({
      output: [
        { type: "reasoning", content: [{ type: "output_text", text: "non-public context" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Reply" }] },
      ],
    });
  };
  assert.equal(await requestChatGptReply(
    [untrustedHistory, { role: "assistant", text: "Earlier answer" }], "Review the file", file,
    "server-key", outbound,
  ), "Reply");
  assert.ok(dispatched);
});

test("unsupported attachments and oversize conversations cannot leave TopRated", async () => {
  const outbound: typeof fetch = async () => assert.fail("An invalid request reached OpenAI");
  await assert.rejects(requestChatGptReply([], "Read this", new File(["test"], "script.html"),
    "server-key", outbound), /Attach one PDF/);
  await assert.rejects(requestChatGptReply([], "x".repeat(90_001), null,
    "server-key", outbound), /too long/);
});

test("both public OneClick hosts use the replacement and retire the legacy bootstrap", () => {
  const entry = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.equal(entry.match(/return await handleChatGptWorkspace\(request\)/g)?.length, 2);
  assert.match(entry, /return retiredChatGptBootstrap\(\)/);
  assert.doesNotMatch(entry, /handleChatGPTProxyRequest|chatgptProxyBootstrapResponse/);
  const workspace = readFileSync(new URL("../src/lib/chatgpt-workspace.server.ts", import.meta.url), "utf8");
  assert.match(workspace, /default-src 'none'/);
  assert.doesNotMatch(workspace, /<script|https:\/\//);
});
