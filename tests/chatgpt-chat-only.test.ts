import assert from "node:assert/strict";
import { CHATGPT_CHAT_ONLY_SCRIPT } from "../src/lib/chatgpt-work-mode";

function run(pressed: "true" | "false") {
  let clicks = 0;
  let tick = () => {};
  const chat = { click: () => { clicks++; } };
  const work = { getAttribute: () => pressed };
  const document = { querySelector: () => ({ querySelectorAll: () => [chat, work] }) };
  const source = CHATGPT_CHAT_ONLY_SCRIPT.replace(/^<script>|<\/script>$/g, "");
  new Function("document", "setInterval", source)(document, (fn: () => void) => { tick = fn; });
  tick();
  return clicks;
}

assert.equal(run("true"), 1, "Work selected: Chat is pressed");
assert.equal(run("false"), 0, "Chat already selected: nothing happens");
console.log("ChatGPT chat-only mode: OK");
