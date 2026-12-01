import assert from "node:assert/strict";
import { test } from "node:test";
import { getPublishedSectionNarrationQuery } from "../src/model/narration.queries";
import { pool } from "../src/database/db";
import r2 from "../src/config/r2";
import {
  buildSectionNarrationText,
  getSectionNarrationService,
  splitNarrationText,
} from "../src/service/narration.service";

test("section narration includes readable published content in a predictable order", () => {
  const narration = buildSectionNarrationText({
    exhibition_title: "Benin: A Living Legacy",
    exhibition_description: "An introduction to <b>Benin</b> &amp; its history.",
    section_id: 12,
    section_title: "The Kingdom",
    introduction: "<p>Discover the kingdom.</p>",
    section_order: 1,
    stories: [
      {
        title: "A royal story",
        excerpt: "Short summary",
        content: "<p>The full story&nbsp;begins here.</p>",
      },
    ],
    artifacts: [
      {
        title: "Bronze plaque",
        artifact_type: "Plaque",
        description: "A <em>historic</em> work.",
        historical_context: "Created centuries ago.",
      },
    ],
    events: [
      {
        title: "The court",
        date_display: "15th century",
        event_date: null,
        description: "A gathering of leaders.",
      },
    ],
  });

  assert.equal(
    narration,
    [
      "Benin: A Living Legacy",
      "An introduction to Benin & its history.",
      "Chapter: The Kingdom",
      "Discover the kingdom.",
      "Story: A royal story. The full story begins here.",
      "Artifact: Bronze plaque. Plaque. A historic work. Created centuries ago.",
      "Event: The court. 15th century. A gathering of leaders.",
    ].join("\n\n"),
  );
});

test("later sections omit the exhibition description and long text is split within the limit", () => {
  const narration = buildSectionNarrationText({
    exhibition_title: "Benin: A Living Legacy",
    exhibition_description: "Only narrated at the start.",
    section_id: 13,
    section_title: "The next chapter",
    introduction: null,
    section_order: 2,
    stories: [],
    artifacts: [],
    events: [],
  });
  const text = `${narration}\n\n${"A sentence for narration. ".repeat(5)}`;
  const chunks = splitNarrationText(text, 40);

  assert.equal(narration.includes("Only narrated at the start."), false);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 40));
  assert.equal(chunks.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " ").trim());
});

test("section narration uses published content and reuses cached audio", async (t) => {
  const originalQuery = pool.query;
  const env = {
    ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
    ELEVENLABS_VOICE_ID: process.env.ELEVENLABS_VOICE_ID,
    R2_ENDPOINT: process.env.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
    R2_PUBLIC_URL: process.env.R2_PUBLIC_URL,
  };
  const cachedKeys = new Set<string>();
  let generationRequests = 0;
  let uploads = 0;

  Object.assign(process.env, {
    ELEVENLABS_API_KEY: "test-api-key",
    ELEVENLABS_VOICE_ID: "test-voice-id",
    R2_ENDPOINT: "https://r2.example.test",
    R2_ACCESS_KEY_ID: "test-access-key",
    R2_SECRET_ACCESS_KEY: "test-secret-key",
    R2_BUCKET_NAME: "test-bucket",
    R2_PUBLIC_URL: "https://cdn.example.test",
  });

  pool.query = (async (query: string, values?: unknown[]) => {
    assert.equal(query, getPublishedSectionNarrationQuery);
    assert.deepEqual(values, ["test-exhibition", 12]);
    return {
      rows: [
        {
          exhibition_title: "Test exhibition",
          exhibition_description: null,
          section_id: 12,
          section_title: "First chapter",
          introduction: "A short introduction.",
          section_order: 1,
          stories: [],
          artifacts: [],
          events: [],
        },
      ],
    };
  }) as typeof pool.query;

  t.mock.method(
    r2,
    "send",
    async (command: { constructor: { name: string }; input: { Key: string } }) => {
      if (command.constructor.name === "HeadObjectCommand") {
        if (cachedKeys.has(command.input.Key)) return {};
        const error = new Error("Missing object");
        error.name = "NotFound";
        throw error;
      }

      if (command.constructor.name === "PutObjectCommand") {
        cachedKeys.add(command.input.Key);
        uploads += 1;
        return {};
      }

      throw new Error(`Unexpected R2 command: ${command.constructor.name}`);
    },
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    generationRequests += 1;
    assert.match(String(input), /test-voice-id/);
    assert.equal(new Headers(init?.headers).get("xi-api-key"), "test-api-key");
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };

  t.after(() => {
    pool.query = originalQuery;
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const first = await getSectionNarrationService("test-exhibition", 12);
  const second = await getSectionNarrationService("test-exhibition", 12);

  assert.equal(first.sectionTitle, "First chapter");
  assert.deepEqual(second.audioUrls, first.audioUrls);
  assert.match(first.audioUrls[0], /^https:\/\/cdn\.example\.test\/narration\/exhibitions\//);
  assert.equal(generationRequests, 1);
  assert.equal(uploads, 1);
});
