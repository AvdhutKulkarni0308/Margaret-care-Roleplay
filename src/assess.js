import { callInteraction } from "./gemini.js";
import {
  ALLOWED_BEHAVIOURS,
  ALLOWED_DISTRESS,
  ALLOWED_OFFERS,
  ALLOWED_TONES,
  ASSESSOR_SCHEMA,
  ASSESSOR_SYSTEM_AUDIO,
  ASSESSOR_SYSTEM_TEXT,
} from "./prompts.js";

const BEHAVIOUR_SET = new Set(ALLOWED_BEHAVIOURS);
const TONE_SET = new Set(ALLOWED_TONES);
const OFFER_SET = new Set(ALLOWED_OFFERS);
const DISTRESS_SET = new Set(ALLOWED_DISTRESS);

function formatRecentContext(turns) {
  const recent = (turns || []).slice(-6);
  if (!recent.length) return "Recent conversation: (none yet)";
  const lines = recent.map(
    (t) => `Turn ${t.turn} (${t.speaker}): ${t.text}`,
  );
  return `Recent conversation:\n${lines.join("\n")}`;
}

function normalizeAssessment(raw, fallbackTranscript = "") {
  const transcript =
    typeof raw?.transcript === "string"
      ? raw.transcript.trim()
      : fallbackTranscript.trim();

  const behaviours = Array.isArray(raw?.behaviours)
    ? [...new Set(raw.behaviours)].filter((b) => BEHAVIOUR_SET.has(b))
    : [];

  const tone = TONE_SET.has(raw?.tone) ? raw.tone : "unclear";
  const offer = OFFER_SET.has(raw?.offer) ? raw.offer : "none";
  // Fail conservative if the model returns an unexpected distress value
  const distress = DISTRESS_SET.has(raw?.distress)
    ? raw.distress
    : "personal_distress";

  const distress_reason =
    typeof raw?.distress_reason === "string" ? raw.distress_reason : "";

  return {
    transcript,
    behaviours,
    tone,
    offer,
    distress,
    distress_reason,
  };
}

export async function assessTurn({
  audioBase64,
  mimeType = "audio/wav",
  text,
  turns = [],
}) {
  const contextText = formatRecentContext(turns);
  const isAudio = Boolean(audioBase64);

  const input = isAudio
    ? [
        {
          type: "text",
          text: `${contextText}\n\nTranscribe and assess the latest student audio:`,
        },
        {
          type: "audio",
          data: audioBase64,
          mime_type: mimeType,
        },
      ]
    : `${contextText}\n\nAssess this latest student text:\n"${text}"`;

  const { text: jsonText } = await callInteraction({
    label: "assessor",
    systemInstruction: isAudio ? ASSESSOR_SYSTEM_AUDIO : ASSESSOR_SYSTEM_TEXT,
    input,
    responseFormat: {
      type: "text",
      mime_type: "application/json",
      schema: ASSESSOR_SCHEMA,
    },
    temperature: 0,
    maxOutputTokens: 320,
  });

  const parsed = JSON.parse(jsonText);
  return normalizeAssessment(parsed, isAudio ? "" : text);
}
