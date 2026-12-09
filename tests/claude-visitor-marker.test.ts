import {strict as assert} from "node:assert";
import {readFileSync} from "node:fs";
// The proxy removes Claude's signed-out "visitor" marker from the page head (9 Dec 2026).
const src=readFileSync(new URL("../src/lib/claude-proxy.server.ts",import.meta.url),"utf8");
const m=src.match(/text = text\.replace\((\/\\sdata-ion-no-sidebar=[^,]+),\s*""\)/);
assert(m,"marker removal present");
const re=eval(m![1]);
assert.equal('<head data-ion-no-sidebar="visit" data-ion-x="1">'.replace(re,""),'<head data-ion-x="1">');
assert.equal("<head data-ion-no-sidebar='visit'>".replace(re,""),"<head>");
assert.equal('<head data-ion-no-sidebar="chat">'.replace(re,""),'<head data-ion-no-sidebar="chat">');
console.log("Visitor marker removal checks passed.");
