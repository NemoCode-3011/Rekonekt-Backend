import { createHash } from "node:crypto";
import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { pool } from "../database/db";
import { getPublishedSectionNarrationQuery } from "../model/narration.queries";
import r2 from "../config/r2";

const MODEL_ID = "eleven_multilingual_v2";
const MAX_CHUNK_CHARACTERS = 4000;
const MAX_NARRATION_CHARACTERS = 20000;

type NarrationItem = {
  title?: string | null;
  excerpt?: string | null;
  content?: string | null;
  artifact_type?: string | null;
  description?: string | null;
  historical_context?: string | null;
  date_display?: string | null;
  event_date?: string | null;
};

type SectionNarrationRow = {
  exhibition_title: string;
  exhibition_description: string | null;
  section_id: number;
  section_title: string;
  introduction: string | null;
  section_order: number;
  stories: NarrationItem[];
  artifacts: NarrationItem[];
  events: NarrationItem[];
};

type NarrationResult = {
  exhibitionSlug: string;
  sectionId: number;
  sectionTitle: string;
  audioUrls: string[];
};

export class NarrationServiceError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "NarrationServiceError";
  }
}

const toPlainText = (value: string | null | undefined) => {
  if (!value) return "";

  return value
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(x[\da-f]+|\d+);/gi, (entity, code: string) => {
      const codePoint =
        code[0].toLowerCase() === "x"
          ? Number.parseInt(code.slice(1), 16)
          : Number.parseInt(code, 10);
      return Number.isInteger(codePoint) &&
        codePoint >= 0 &&
        codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : entity;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

export const buildSectionNarrationText = (row: SectionNarrationRow) => {
  const lines = [
    row.exhibition_title,
    row.section_order === 1 ? toPlainText(row.exhibition_description) : "",
    `Chapter: ${row.section_title}`,
    toPlainText(row.introduction),
  ];

  for (const story of row.stories ?? []) {
    const body = toPlainText(story.content || story.excerpt);
    lines.push(`Story: ${toPlainText(story.title)}. ${body}`);
  }

  for (const artifact of row.artifacts ?? []) {
    const details = [
      toPlainText(artifact.artifact_type),
      toPlainText(artifact.description),
      toPlainText(artifact.historical_context),
    ].filter(Boolean);
    lines.push(
      joinNarrationParts([`Artifact: ${toPlainText(artifact.title)}`, ...details]),
    );
  }

  for (const event of row.events ?? []) {
    const date = toPlainText(event.date_display || event.event_date);
    const details = [date, toPlainText(event.description)].filter(Boolean);
    lines.push(
      joinNarrationParts([`Event: ${toPlainText(event.title)}`, ...details]),
    );
  }

  return lines.map(toPlainText).filter(Boolean).join("\n\n");
};

const joinNarrationParts = (parts: string[]) =>
  parts
    .filter(Boolean)
    .reduce((sentence, part) => {
      if (!sentence) return part;
      return `${sentence}${/[.!?]["')\]]?$/.test(sentence) ? " " : ". "}${part}`;
    }, "");

export const splitNarrationText = (
  text: string,
  maxCharacters = MAX_CHUNK_CHARACTERS,
) => {
  const chunks: string[] = [];
  let remaining = text.trim();

  while (remaining.length > maxCharacters) {
    let splitAt = remaining.lastIndexOf("\n\n", maxCharacters);
    if (splitAt < maxCharacters / 2) {
      const sentenceEnd = remaining.lastIndexOf(". ", maxCharacters);
      splitAt = sentenceEnd >= maxCharacters / 2 ? sentenceEnd + 1 : sentenceEnd;
    }
    if (splitAt < maxCharacters / 2) {
      splitAt = Math.max(
        remaining.lastIndexOf(" ", maxCharacters),
        remaining.lastIndexOf("\n", maxCharacters),
      );
    }
    if (splitAt <= 0) splitAt = maxCharacters;

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
};

const requireStorageConfig = () => {
  const names = [
    "R2_ENDPOINT",
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET_NAME",
    "R2_PUBLIC_URL",
  ] as const;
  const missing = names.filter((name) => !process.env[name]);

  if (missing.length > 0) {
    throw new NarrationServiceError(
      "NARRATION_STORAGE_NOT_CONFIGURED",
      503,
      "Narration storage is not configured",
    );
  }

  return {
    bucket: process.env.R2_BUCKET_NAME!,
    publicUrl: process.env.R2_PUBLIC_URL!.replace(/\/+$/, ""),
  };
};

const isNotFoundError = (error: unknown) => {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey"
  );
};

const getOrCreateAudioUrl = async (
  text: string,
  voiceId: string,
  storage: { bucket: string; publicUrl: string },
) => {
  const hash = createHash("sha256")
    .update(`${MODEL_ID}\0${voiceId}\0${text}`)
    .digest("hex");
  const key = `narration/exhibitions/${hash}.mp3`;

  try {
    await r2.send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }));
    return `${storage.publicUrl}/${key}`;
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new NarrationServiceError(
      "NARRATION_NOT_CONFIGURED",
      503,
      "ElevenLabs narration is not configured",
    );
  }

  let response: Response;
  try {
    response = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: MODEL_ID,
        }),
        signal: AbortSignal.timeout(60_000),
      },
    );
  } catch {
    throw new NarrationServiceError(
      "NARRATION_PROVIDER_UNAVAILABLE",
      502,
      "The narration provider could not be reached",
    );
  }

  if (!response.ok) {
    console.error(
      "ElevenLabs narration request failed with status",
      response.status,
    );
    throw new NarrationServiceError(
      "NARRATION_PROVIDER_ERROR",
      502,
      "The narration provider could not generate audio",
    );
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (audio.length === 0) {
    throw new NarrationServiceError(
      "NARRATION_PROVIDER_ERROR",
      502,
      "The narration provider returned empty audio",
    );
  }

  await r2.send(
    new PutObjectCommand({
      Bucket: storage.bucket,
      Key: key,
      Body: audio,
      ContentType: "audio/mpeg",
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );

  return `${storage.publicUrl}/${key}`;
};

export const getSectionNarrationService = async (
  slug: string,
  sectionId: number,
): Promise<NarrationResult> => {
  const result = await pool.query<SectionNarrationRow>(
    getPublishedSectionNarrationQuery,
    [slug, sectionId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new NarrationServiceError(
      "NARRATION_CONTENT_NOT_FOUND",
      404,
      "Published exhibition section not found",
    );
  }

  const text = buildSectionNarrationText(row);
  if (text.length > MAX_NARRATION_CHARACTERS) {
    throw new NarrationServiceError(
      "NARRATION_SECTION_TOO_LONG",
      413,
      "This section is too long to narrate in one request",
    );
  }

  const voiceId = process.env.ELEVENLABS_VOICE_ID;
  if (!voiceId) {
    throw new NarrationServiceError(
      "NARRATION_NOT_CONFIGURED",
      503,
      "ElevenLabs narration is not configured",
    );
  }

  const storage = requireStorageConfig();
  const chunks = splitNarrationText(text);
  const audioUrls = await Promise.all(
    chunks.map((chunk) => getOrCreateAudioUrl(chunk, voiceId, storage)),
  );

  return {
    exhibitionSlug: slug,
    sectionId: row.section_id,
    sectionTitle: row.section_title,
    audioUrls,
  };
};
