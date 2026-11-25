#!/usr/bin/env node
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { parseEnv } from "node:util";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const api = "https://api.deepseek.com/v1/tools";
const credentialFile = join(homedir(), ".config", "deepseek-tools-mcp", ".env");
let key = process.env.DEEPSEEK_API_KEY?.trim();
if (!key) {
  try {
    key = parseEnv(await readFile(credentialFile, "utf8")).DEEPSEEK_API_KEY?.trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const server = new McpServer({ name: "deepseek-tools", version: "0.1.0" });
const text = z.string().refine((value) => value.trim().length > 0, "Must not be blank");
const searchText = text.refine((value) => [...value].length <= 128, "Maximum 128 Unicode characters");
const localFile = z.string().refine(isAbsolute, "Use an absolute local file path");
const MiB = 1024 * 1024;

async function request(endpoint, payload, timeout, signal) {
  if (!key) throw new Error(`Set DEEPSEEK_API_KEY or add it to ${credentialFile}`);

  const headers = { Authorization: `Bearer ${key}` };
  let body = payload;
  if (!(payload instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(payload);
  }
  const response = await fetch(`${api}/${endpoint}`, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => null);
    throw new Error(`DeepSeek ${endpoint} HTTP ${response.status}${errorBody?.error?.message ? `: ${errorBody.error.message}` : ""}`);
  }
  return response;
}

async function jsonRequest(endpoint, payload, timeout, signal) {
  const data = await (await request(endpoint, payload, timeout, signal)).json();
  if (data?.error) {
    throw new Error(`DeepSeek ${endpoint}: ${data.error.message ?? "request failed"}`);
  }
  return data;
}

async function upload(path, limit) {
  const info = await stat(path);
  if (!info.isFile()) throw new Error("Provide a regular local file");
  if (info.size < 1 || info.size > limit * MiB) {
    throw new Error(`File must be non-empty and at most ${limit} MiB`);
  }

  const file = await openAsBlob(path);
  if (file.size !== info.size) throw new Error("Input file size changed. Retry with a stable file.");
  const form = new FormData();
  form.append("file", file, basename(path));
  return form;
}

function register(name, description, inputSchema, handler, { readOnlyHint = true } = {}) {
  server.registerTool(`deepseek_${name}`, {
    description,
    inputSchema,
    annotations: { readOnlyHint, destructiveHint: false, openWorldHint: true },
  }, async (args, { signal }) => {
    try {
      const data = await handler(args, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
        structuredContent: data,
      };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
      return {
        isError: true,
        content: [{ type: "text", text: key ? message.replaceAll(key, "[redacted]") : message }],
      };
    }
  });
}

register("search", "Search the web with DeepSeek and return ranked results with URLs and summaries.", {
  query: searchText.describe("Search query. Supports site:, -site:, and quoted phrases."),
  count: z.number().int().min(1).max(50).optional(),
  ori_question: searchText.nullable().optional(),
  localization: z.string().optional().describe("Optional localization IP address."),
  need_content: z.boolean().optional().describe("Include page body in each result. Defaults to false."),
}, (args, signal) => jsonRequest("search", args, 60_000, signal));

register("fetch", "Retrieve the title and Markdown body of a web page via DeepSeek.", {
  url: z.string().max(8192).refine((value) => {
    const url = URL.parse(value);
    return url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  }, "Use an HTTP(S) URL without credentials"),
}, (args, signal) => jsonRequest("fetch", args, 60_000, signal));

register("ocr", "Upload a local PDF, Word, PowerPoint, or image file to DeepSeek for page-by-page OCR.", {
  file_path: localFile,
  purpose: z.enum(["text_recognition", "rich_layout_recognition"]).default("text_recognition"),
}, async ({ file_path, purpose }, signal) => {
  const form = await upload(file_path, 100);
  form.append("purpose", purpose);
  return jsonRequest("ocr", form, 190_000, signal);
});

register("asr", "Upload a local 16-bit PCM WAV or Ogg Opus audio file to DeepSeek for transcription.", {
  file_path: localFile,
}, async ({ file_path }, signal) => {
  return jsonRequest("asr", await upload(file_path, 8), 120_000, signal);
});

register("tts", "Synthesize text with DeepSeek and save the audio to a new local file. Returns its absolute path.", {
  text: text.refine((value) => {
    const characters = [...value];
    const hanCount = characters.filter((character) => /\p{Script=Han}/u.test(character)).length;
    return characters.length + hanCount <= 10_000;
  }, "Maximum 10,000 billable characters (Han characters count twice)"),
  voice_id: z.enum(["stella", "tide"]).optional(),
  format: z.enum(["wav", "pcm"]).default("wav"),
  filter_markdown: z.boolean().optional(),
}, async (args, signal) => {
  const response = await request("tts", args, 120_000, signal);
  const mime_type = `audio/${args.format}`;
  if (!response.body || response.headers.get("content-type")?.split(";")[0].trim() !== mime_type) {
    await response.body?.cancel();
    throw new Error("DeepSeek TTS did not return the requested audio format");
  }

  const directory = await mkdtemp(join(tmpdir(), "deepseek-tts-"));
  const path = join(directory, `speech.${args.format}`);
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
    const { size } = await stat(path);
    if (!size) throw new Error("DeepSeek TTS returned empty audio");
    return { path, mime_type, bytes: size };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}, { readOnlyHint: false });

await server.connect(new StdioServerTransport());
