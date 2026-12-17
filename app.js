/* ==========================================================================
   SyntaxShift // Humanizer — frontend logic
   Zero-signup, paste-to-output text humanizer.
   ========================================================================== */

"use strict";

/* --------------------------------------------------------------------------
 * Configuration
 * ------------------------------------------------------------------------ */

// Paste your Cloudflare Worker URL here after deploying worker.js, e.g.
//   const API_ENDPOINT = "https://syntaxshift-worker.your-name.workers.dev/rewrite";
const API_ENDPOINT = "https://YOUR-WORKER-NAME.workers.dev/rewrite";

// Hard cap enforced on both the frontend and the Worker.
const WORD_LIMIT = 2000;

// While API_ENDPOINT still contains the placeholder, the app runs in demo
// mode and rewrites locally with a small mock transformer, so the GitHub
// Pages site is fully functional before the Worker is deployed.
const DEMO_MODE = !API_ENDPOINT || API_ENDPOINT.includes("YOUR-WORKER-NAME");

const MODES = ["natural", "academic", "concise"];

/* --------------------------------------------------------------------------
 * Element references
 * ------------------------------------------------------------------------ */

const els = {
  input: document.getElementById("input-text"),
  output: document.getElementById("output-text"),
  wordCount: document.getElementById("word-count"),
  outputCount: document.getElementById("output-count"),
  elapsed: document.getElementById("elapsed"),
  status: document.getElementById("status"),
  humanizeBtn: document.getElementById("humanize-btn"),
  humanizeLabel: document.getElementById("humanize-label"),
  spinner: document.getElementById("spinner"),
  copyBtn: document.getElementById("copy-btn"),
  clearBtn: document.getElementById("clear-btn"),
  uploadBtn: document.getElementById("upload-btn"),
  fileInput: document.getElementById("file-input"),
  avatar: document.getElementById("avatar"),
  modeButtons: Array.from(document.querySelectorAll(".mode-btn")),
  demoBadge: document.getElementById("demo-badge"),
};

let selectedMode = "natural";
let startTime = 0;
let copiedTimer = null;

/* --------------------------------------------------------------------------
 * Word counting
 * ------------------------------------------------------------------------ */

function countWords(text) {
  const trimmed = (text || "").trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function updateWordCount() {
  const count = countWords(els.input.value);
  els.wordCount.textContent = `${count.toLocaleString()} / ${WORD_LIMIT.toLocaleString()} words`;
  els.wordCount.classList.toggle("over-limit", count > WORD_LIMIT);
  return count;
}

function updateOutputCount() {
  const count = countWords(els.output.value);
  els.outputCount.textContent = `${count.toLocaleString()} words`;
}

/* --------------------------------------------------------------------------
 * Status + processing state
 * ------------------------------------------------------------------------ */

function setStatus(message, kind) {
  els.status.textContent = message;
  els.status.classList.remove("status-busy", "status-success", "status-error");
  if (kind) els.status.classList.add(`status-${kind}`);
}

function setProcessing(isProcessing) {
  els.humanizeBtn.disabled = isProcessing;
  els.spinner.hidden = !isProcessing;
  els.humanizeLabel.textContent = isProcessing ? "Rewriting…" : "Humanize & Rephrase";
}

/* --------------------------------------------------------------------------
 * Demo (mock) rewrite — only used while the Worker URL is still a placeholder
 * ------------------------------------------------------------------------ */

const DEMO_SWAPS = [
  [/\bFurthermore,?\s*/gi, "Also, "],
  [/\bMoreover,?\s*/gi, "On top of that, "],
  [/\bIn addition,?\s*/gi, "Plus, "],
  [/\bIt is important to note that\s*/gi, ""],
  [/\bIn summary,?\s*/gi, "To sum up, "],
  [/\bDelve\b/g, "explore"],
  [/\bdelve\b/g, "explore"],
];

function applyDemoSwaps(paragraph, mode) {
  let out = paragraph;
  for (const [pattern, replacement] of DEMO_SWAPS) {
    out = out.replace(pattern, replacement);
  }
  if (mode === "concise") {
    out = out
      .replace(/\bin order to\b/gi, "to")
      .replace(/\bdue to the fact that\b/gi, "because")
      .replace(/\bat this point in time\b/gi, "now");
  }
  return out.replace(/\s+([.,;:!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
}

function mockRewrite(text, mode) {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((paragraph) => applyDemoSwaps(paragraph, mode))
    .join("\n\n");
}

function mockRewriteAsync(text, mode) {
  // Simulate a realistic 10–60s round trip on a short delay so the UI flow
  // (spinner, timer, status) can be exercised without a backend.
  const delay = 1200 + Math.random() * 1200;
  return new Promise((resolve) => {
    setTimeout(() => resolve(mockRewrite(text, mode)), delay);
  });
}

/* --------------------------------------------------------------------------
 * Live API
 * ------------------------------------------------------------------------ */

async function fetchRewrite(text, mode) {
  let response;
  try {
    response = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ text, mode }),
    });
  } catch (networkError) {
    throw new Error("Network error — check your connection and try again.");
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch (parseError) {
    payload = null;
  }

  if (!response.ok) {
    if (response.status === 429) {
      throw new Error("Rate limit reached — wait a moment and try again.");
    }
    const detail = payload && typeof payload.error === "string" ? payload.error : "";
    if (detail) {
      throw new Error(`Server error (${response.status}): ${detail}`);
    }
    throw new Error(`Server error (${response.status}). Please try again.`);
  }

  if (!payload || typeof payload.rewritten !== "string" || !payload.rewritten.trim()) {
    throw new Error("The server returned an empty response. Please try again.");
  }

  return payload.rewritten;
}

/* --------------------------------------------------------------------------
 * Main action
 * ------------------------------------------------------------------------ */

async function handleHumanize() {
  const text = els.input.value;
  const count = countWords(text);

  if (count === 0) {
    setStatus("Add some text first — paste it or upload a .txt / .md file.", "error");
    els.input.focus();
    return;
  }

  if (count > WORD_LIMIT) {
    setStatus(
      `That's ${count.toLocaleString()} words — the limit is ${WORD_LIMIT.toLocaleString()}. Trim it down and retry.`,
      "error"
    );
    return;
  }

  setProcessing(true);
  setStatus(
    DEMO_MODE ? "Demo mode — running a local mock rewrite…" : "Rewriting…",
    "busy"
  );
  startTime = performance.now();

  try {
    const rewritten = DEMO_MODE
      ? await mockRewriteAsync(text, selectedMode)
      : await fetchRewrite(text, selectedMode);

    const seconds = (performance.now() - startTime) / 1000;
    els.output.value = rewritten;
    updateOutputCount();
    els.elapsed.textContent = `Done in ${seconds.toFixed(1)}s`;
    setStatus(
      DEMO_MODE
        ? `Complete (demo mock output) — done in ${seconds.toFixed(1)}s`
        : `Complete — done in ${seconds.toFixed(1)}s`,
      "success"
    );
  } catch (error) {
    setStatus(
      error && error.message ? error.message : "Something went wrong. Please try again.",
      "error"
    );
  } finally {
    setProcessing(false);
  }
}

/* --------------------------------------------------------------------------
 * Clipboard
 * ------------------------------------------------------------------------ */

function legacyCopy(text) {
  els.output.focus();
  els.output.select();
  const succeeded = document.execCommand("copy");
  window.getSelection()?.removeAllRanges();
  els.output.blur();
  if (!succeeded) {
    throw new Error("Clipboard is unavailable — select the output text and copy it manually.");
  }
}

async function handleCopy() {
  const text = els.output.value;
  if (!text.trim()) {
    setStatus("Nothing to copy yet — run a rewrite first.", "error");
    return;
  }

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      legacyCopy(text);
    }
  } catch (primaryError) {
    try {
      legacyCopy(text);
    } catch (fallbackError) {
      setStatus(
        fallbackError && fallbackError.message
          ? fallbackError.message
          : "Copy failed — select the output text and copy it manually.",
        "error"
      );
      return;
    }
  }

  flashCopied();
}

function flashCopied() {
  if (copiedTimer) clearTimeout(copiedTimer);
  els.copyBtn.textContent = "Copied!";
  els.copyBtn.classList.add("is-copied");
  copiedTimer = setTimeout(() => {
    els.copyBtn.textContent = "Copy to Clipboard";
    els.copyBtn.classList.remove("is-copied");
    copiedTimer = null;
  }, 1500);
}

/* --------------------------------------------------------------------------
 * File upload
 * ------------------------------------------------------------------------ */

function handleFile() {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (!file) return;

  const supported =
    /\.(txt|md)$/i.test(file.name) || /text\/(plain|markdown)/i.test(file.type);
  if (!supported) {
    setStatus("Only .txt and .md files are supported.", "error");
    els.fileInput.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = () => {
    els.input.value = String(reader.result || "");
    updateWordCount();
    setStatus(
      `Loaded "${file.name}" (${countWords(els.input.value).toLocaleString()} words).`,
      "success"
    );
  };
  reader.onerror = () => {
    setStatus("Could not read that file — please try again.", "error");
  };
  reader.readAsText(file);
  els.fileInput.value = "";
}

/* --------------------------------------------------------------------------
 * Mode selector
 * ------------------------------------------------------------------------ */

function selectMode(mode) {
  if (!MODES.includes(mode)) return;
  selectedMode = mode;
  els.modeButtons.forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

/* --------------------------------------------------------------------------
 * Avatar fallback — if assets/avatar.png is missing, hide the broken <img>
 * and leave the terminal icon visible instead.
 * ------------------------------------------------------------------------ */

function handleAvatarError() {
  if (els.avatar) els.avatar.classList.add("is-hidden");
}

/* --------------------------------------------------------------------------
 * Wiring + init
 * ------------------------------------------------------------------------ */

els.input.addEventListener("input", updateWordCount);
els.humanizeBtn.addEventListener("click", handleHumanize);
els.copyBtn.addEventListener("click", handleCopy);
els.clearBtn.addEventListener("click", () => {
  els.input.value = "";
  updateWordCount();
  els.input.focus();
  setStatus("Input cleared.", "");
});
els.uploadBtn.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", handleFile);
els.avatar.addEventListener("error", handleAvatarError);

els.modeButtons.forEach((btn) => {
  btn.addEventListener("click", () => selectMode(btn.dataset.mode));
});

// Ctrl/Cmd + Enter triggers a rewrite from the input box.
els.input.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    if (!els.humanizeBtn.disabled) handleHumanize();
  }
});

updateWordCount();
updateOutputCount();
selectMode("natural");

if (DEMO_MODE && els.demoBadge) {
  els.demoBadge.hidden = false;
}
