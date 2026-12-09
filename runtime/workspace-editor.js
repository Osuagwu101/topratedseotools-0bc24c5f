(() => {
  const form = document.querySelector("form[data-tool]");
  const tool = form.dataset.tool;
  const input = document.querySelector("#writing-input");
  const output = document.querySelector("#writing-output");
  const status = document.querySelector("#tool-status");
  const submit = form.querySelector('[type="submit"]');
  const retry = document.querySelector("#retry");

  async function request(path, body, operation) {
    const headers = { "content-type": "application/json", "platform-type": "webapp", "qb-product": "paraphraser" };
    if (operation) headers["x-trst-operation"] = operation;
    const response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    if (response.status === 401) throw new Error("Launch QuillBot again from your writer dashboard.");
    if (response.status === 429) throw new Error("Your daily QuillBot limit has been reached.");
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.code === "QB-02"
      ? "This QuillBot tool is temporarily unavailable. Contact Admin with reference QB-02."
      : "QuillBot could not process this text. Please try again.");
    return { data, operation: response.headers.get("x-trst-operation") };
  }

  function firstAlternative(value) {
    if (Array.isArray(value)) {
      for (const item of value) {
        const text = firstAlternative(item);
        if (text) return text;
      }
    } else if (value && typeof value === "object") {
      if (typeof value.alt === "string" && value.alt.trim()) return value.alt;
      return firstAlternative(Object.values(value));
    }
    return "";
  }

  async function processText(text) {
    if (tool === "Paraphraser") {
      const { operation } = await request("/api/utils/sentence-spiltter", { fallback: true, text });
      const { data } = await request("/api/paraphraser/single-paraphrase/2", {
        fthresh: -1, autoflip: false, wikify: false, inputLang: "en", strength: 2,
        quoteIndex: -1, text, frozenWords: [], nBeams: 4, freezeQuotes: true,
        preferActive: false, dialect: "US", promptVersion: "v2", multilingualModelVersion: "v2",
      }, operation);
      const result = firstAlternative(data?.data);
      if (!result) throw new Error("QuillBot returned no paraphrase. Try again with a shorter passage.");
      return result;
    }
    if (tool === "AI Detector") {
      const { data } = await request("/api/ai-detector/score?version=2", {
        language: "en", text, explain: true, origin: "text-editor-aidr", checkType: "foreground",
      });
      const score = data?.data?.value?.aiScore;
      if (typeof score !== "number") throw new Error("QuillBot returned no score.");
      return `AI-generated: ${Math.round(score <= 1 ? score * 100 : score)}%`;
    }
    const { data } = await request("/api/summarizer/summarize-para/abs", {
      para: text, lang: "en", modeId: "abs", ratio: 0.5,
    });
    if (typeof data?.data?.summary !== "string" || !data.data.summary.trim()) {
      throw new Error("QuillBot returned no summary.");
    }
    return data.data.summary;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || submit.disabled) return;
    submit.disabled = true;
    retry.hidden = true;
    output.hidden = true;
    status.textContent = "Processing…";
    try {
      const result = await processText(text);
      output.textContent = result;
      output.hidden = false;
      status.textContent = "Result ready.";
      if (tool === "Paraphraser") {
        try {
          await request("/__trst/history", { input: text, output: result });
        } catch {
          status.textContent = "Result ready. QuillBot could not save it to your history.";
        }
      }
    } catch (error) {
      status.textContent = error.name === "TimeoutError" ? "QuillBot took too long. Please retry." : error.message;
      retry.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });

  retry.addEventListener("click", () => form.requestSubmit());
  document.querySelector("#history").addEventListener("click", async () => {
    const panel = document.querySelector("#history-results");
    panel.textContent = "Loading your history…";
    try {
      const { data } = await request("/__trst/history");
      const items = data.items ?? [];
      panel.replaceChildren(...items.map((item) => {
        const card = document.createElement("article");
        card.className = "card";
        const label = document.createElement("strong");
        label.textContent = item.tool || "Paraphraser";
        const original = document.createElement("p");
        original.textContent = item.input;
        const result = document.createElement("p");
        result.textContent = item.output;
        card.append(label, original, result);
        return card;
      }));
      if (!items.length) panel.textContent = "No saved results yet.";
    } catch (error) {
      panel.textContent = error.message;
    }
  });
  submit.disabled = false;
})();
