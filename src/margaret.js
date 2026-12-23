import { callInteraction } from "./gemini.js";
import { buildMargaretSystem } from "./prompts.js";

export const OPENING_LINE =
  "Oh, hello there. If you're here about a shower, I really don't need one... I already had a wash this morning, and that bathroom is far too cold.";

function turnsToSteps(turns) {
  const steps = [];
  if (turns.length > 0 && turns[0].speaker === "Margaret") {
    steps.push({
      type: "user_input",
      content: [{ type: "text", text: "(The care student enters the room.)" }],
    });
  }

  for (const turn of turns) {
    steps.push({
      type: turn.speaker === "Margaret" ? "model_output" : "user_input",
      content: [{ type: "text", text: turn.text }],
    });
  }
  return steps;
}

function replyIndicatesAgreement(replyText) {
  const text = (replyText || "").toLowerCase();
  const agrees =
    /\b(all right|alright|very well|okay|suppose|at the sink|after my tea|later then|let's do that)\b/.test(
      text,
    );
  const refuses =
    /\b(no thank you|won't|will not|don't want|do not want|refuse|not having)\b/.test(
      text,
    );
  return agrees && !refuses;
}

export async function generateMargaretReply(session, { canAgree, offer }) {
  const systemInstruction = buildMargaretSystem({
    mood: session.mood,
    canAgree,
    consent: session.consent,
  });

  const { text: reply } = await callInteraction({
    label: "margaret",
    systemInstruction,
    input: turnsToSteps(session.turns),
    temperature: 0.7,
    maxOutputTokens: 200,
  });

  const cleanReply = reply.trim();

  if (canAgree && replyIndicatesAgreement(cleanReply)) {
    const agreedOption =
      offer && offer !== "none"
        ? offer
        : session.lastOffer !== "none"
          ? session.lastOffer
          : "wash";
    session.consent = agreedOption;
    session.events.push({ type: "consent_agreed", option: agreedOption });
  }

  return cleanReply;
}
