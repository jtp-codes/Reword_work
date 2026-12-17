/* ==========================================================================
   SyntaxShift // Humanizer — Cloudflare Worker backend
   --------------------------------------------------------------------------
   A lightweight CORS-enabled proxy that:
     1. Validates the incoming text (non-empty, <= 2,000 words).
     2. Injects the humanization system prompt.
     3. Calls any OpenAI-compatible /chat/completions endpoint.
     4. Returns JSON: { "rewritten": "<output text>" }

   The LLM API key lives ONLY in Worker secrets — never in this file and
   never in the static frontend.

   Required secret:
     wrangler secret put LLM_API_KEY

   Optional secrets:
     wrangler secret put LLM_BASE_URL     # default: https://api.openai.com/v1
     wrangler secret put LLM_MODEL        # default: gpt-4o-mini
   ========================================================================== */

"use strict";

/* --------------------------------------------------------------------------
 * Embedded system prompt (injected on every rewrite)
 * ------------------------------------------------------------------------ */

const SYSTEM_PROMPT = `You are an expert human editor and writer. Rewrite the user's text so it reads naturally, clearly, and like it was written from scratch by a real person while preserving all original facts, meaning, and intent.

Rules:
1. Output ONLY the rewritten text. No greetings, no explanations, no intro/outro remarks, no added markdown headings.
2. Avoid stiff, overused phrasing such as "Furthermore", "Moreover", "In addition", "Delve", "Tapestry", "Testament", "Crucially", "Pivotal", "In summary", and "It is important to note". Use natural transitions instead.
3. Vary sentence length and rhythm naturally. Mix short, direct sentences with longer, flowing ones. Prefer active voice and plain, idiomatic wording over mechanical prose.
4. Match the requested mode:
   - \`natural\`: conversational, clear, organic flow.
   - \`academic\`: polished, objective, and well-structured without sounding robotic.
   - \`concise\`: tighter, sharper, fluff-free.
5. Preserve the approximate paragraph structure and overall length of the input (up to 2,000 words).
6. Never ask the user for details or clarification. Rewrite immediately.`;

/* --------------------------------------------------------------------------
 * Configuration defaults (override via Worker secrets)
 * ------------------------------------------------------------------------ */

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o-mini";
const WORD_LIMIT = 2000;
const UPSTREAM_TIMEOUT_MS = 110000;
const VALID_MODES = new Set(["natural", "academic", "concise"]);

/* --------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------ */

function countWords(text) {
  const trimmed = String(text || "").trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function isAllowedOrigin(origin) {
  if (!origin) return false;
  // GitHub Pages user/project sites (https://<user>.github.io)
  if (/^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin)) return true;
  // Cloudflare Pages previews
  if (/^https:\/\/[a-z0-9-]+\.pages\.dev$/i.test(origin)) return true;
  // Local development
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function buildCorsHeaders(origin) {
  // Echo the request origin when it is a known static-hosting origin; the
  // proxy sends no credentials, so "*" is a safe fallback for custom domains.
  return {
    "Access-Control-Allow-Origin": isAllowedOrigin(origin) ? origin : "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function jsonResponse(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...buildCorsHeaders(origin),
    },
  });
}

/* --------------------------------------------------------------------------
 * Worker entry point
 * ------------------------------------------------------------------------ */

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";

    // CORS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin),
      });
    }

    if (request.method !== "POST") {
      return jsonResponse({ error: "Method not allowed. Use POST /rewrite." }, 405, origin);
    }

    // Parse + validate the body
    let body;
    try {
      body = await request.json();
    } catch (parseError) {
      return jsonResponse({ error: "Invalid JSON body." }, 400, origin);
    }

    const text = typeof body.text === "string" ? body.text : "";
    const mode = VALID_MODES.has(body.mode) ? body.mode : "natural";
    const words = countWords(text);

    if (words === 0) {
      return jsonResponse({ error: "Text is empty." }, 400, origin);
    }
    if (words > WORD_LIMIT) {
      return jsonResponse(
        { error: `Text exceeds the ${WORD_LIMIT.toLocaleString()}-word limit (${words.toLocaleString()} words).` },
        400,
        origin
      );
    }

    // Secrets — the API key never leaves the Worker.
    const apiKey = env.LLM_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        { error: "LLM_API_KEY is not configured. Run: wrangler secret put LLM_API_KEY" },
        500,
        origin
      );
    }

    const baseUrl = String(env.LLM_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
    const model = env.LLM_MODEL || DEFAULT_MODEL;

    // Call the OpenAI-compatible chat completions endpoint.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const upstream = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: `Mode: ${mode}\n\n${text}` },
          ],
          temperature: 0.7,
        }),
        signal: controller.signal,
      });

      if (!upstream.ok) {
        let detail = "";
        try {
          detail = (await upstream.text()).slice(0, 500);
        } catch (ignored) {
          detail = "";
        }
        if (upstream.status === 429) {
          return jsonResponse(
            { error: "Rate limit reached — wait a moment and try again.", detail },
            429,
            origin
          );
        }
        return jsonResponse(
          { error: `LLM provider error (${upstream.status}).`, detail },
          502,
          origin
        );
      }

      const data = await upstream.json();
      const rewritten = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : null;

      if (typeof rewritten !== "string" || !rewritten.trim()) {
        return jsonResponse({ error: "The LLM returned an empty response." }, 502, origin);
      }

      return jsonResponse({ rewritten }, 200, origin);
    } catch (upstreamError) {
      const message =
        upstreamError && upstreamError.name === "AbortError"
          ? "The LLM took too long to respond. Please try again."
          : `Upstream request failed: ${(upstreamError && upstreamError.message) || "unknown error"}`;
      return jsonResponse({ error: message }, 502, origin);
    } finally {
      clearTimeout(timeout);
    }
  },
};
