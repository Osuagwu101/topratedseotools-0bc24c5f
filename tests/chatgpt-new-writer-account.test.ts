import assert from "node:assert/strict";
import { chooseChatGptAccountForNewWriter as choose } from "../src/lib/chatgpt-new-writer-account";

const account = (account_key: string, extra: Record<string, unknown> = {}) => ({
  account_key, status: "stored", verified_at: "2026-12-09T00:00:00Z", lastError: null, ...extra,
});

assert.equal(choose([account("account_1", { lastError: "upstream_401" }), account("account_2")]), "account_2");
assert.equal(choose([account("account_2", { lastError: "upstream_401" }), account("account_3")]), "account_3");
assert.equal(choose([account("account_2", { verified_at: null }), account("account_1")]), "account_1");
assert.equal(choose([account("account_2", { status: "revoked" })]), null);
assert.equal(choose([account("account_2"), account("account_3"), account("account_1", { verified_at: null })]), "account_1");
assert.equal(choose([]), null);
console.log("ChatGPT new-writer account choice: OK");
