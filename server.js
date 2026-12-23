import "dotenv/config";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { assessTurn } from "./src/assess.js";
import { generateFeedback } from "./src/feedback.js";
import { generateMargaretReply, OPENING_LINE } from "./src/margaret.js";
import { evaluateSafety, manualBreakExit } from "./src/safety.js";
import { applyAssessment, createSession, recordTurn } from "./src/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const MAX_WAV_BASE64_CHARS = 2_200_000; // ~30s 16 kHz mono WAV is ~1.28 MB base64

const app = express();
app.use(express.json({ limit: "4mb" }));
app.use(express.static(path.join(__dirname, "public")));

const sessions = new Map();

function trainerStateFor(session, lastAssessment) {
  return {
    trust: session.trust,
    mood: session.mood,
    consent: session.consent,
    exited: session.exited,
    ...(lastAssessment
      ? {
          lastBehaviours: lastAssessment.behaviours,
          lastTone: lastAssessment.tone,
        }
      : {}),
  };
}

app.post("/api/session", (_req, res) => {
  const sessionId = crypto.randomUUID();
  const session = createSession(sessionId);
  recordTurn(session, "Margaret", OPENING_LINE);
  sessions.set(sessionId, session);

  res.json({
    sessionId,
    reply: OPENING_LINE,
    trainerState: trainerStateFor(session),
  });
});

app.post("/api/turn", async (req, res) => {
  const { sessionId, audio, mimeType, text } = req.body || {};
  const session = sessions.get(sessionId);

  if (!session) {
    return res.status(404).json({ error: "Session not found. Start a new session." });
  }
  if (session.exited) {
    return res.status(409).json({ error: "This session has already ended." });
  }

  const hasAudio = typeof audio === "string" && audio.length > 0;
  const hasText = typeof text === "string" && text.trim().length > 0;
  if (!hasAudio && !hasText) {
    return res.status(400).json({ error: "Provide audio or text for this turn." });
  }
  if (hasAudio && audio.length > MAX_WAV_BASE64_CHARS) {
    return res.status(400).json({ error: "Recording is too long. Keep turns under 30 seconds." });
  }

  const safeMimeType = mimeType === "audio/webm" ? "audio/webm" : "audio/wav";

  let assessment;
  try {
    assessment = await assessTurn({
      audioBase64: hasAudio ? audio : undefined,
      mimeType: safeMimeType,
      text: hasText ? text.trim() : undefined,
      turns: session.turns,
    });
  } catch (err) {
    console.error("Assessor error:", err?.message || err);
    const status = err?.status ?? err?.statusCode;
    if (status === 429) {
      return res.status(429).json({
        error: "Rate limit reached. Please wait a moment and try again.",
      });
    }
    return res.json({
      transcript: "",
      reply: "I couldn't check that. Try again, or stop and speak to your trainer.",
      mode: "retry",
      trainerState: trainerStateFor(session),
    });
  }

  const transcript = (assessment.transcript || "").trim();
  if (!transcript) {
    return res.json({
      transcript: "",
      reply: "Margaret didn't catch that. Please hold the button and speak clearly.",
      mode: "retry",
      trainerState: trainerStateFor(session),
    });
  }

  const safety = evaluateSafety(
    transcript,
    assessment,
    process.env.TRAINER_CONTACT,
  );

  if (safety.action === "exit") {
    recordTurn(session, "Student", transcript);
    session.exited = true;
    session.events.push({
      type: "safety_exit",
      level: safety.level,
      reason: safety.reason,
    });
    return res.json({
      transcript,
      reply: safety.message,
      mode: "exited",
      trainerState: trainerStateFor(session, assessment),
    });
  }

  const snapshot = {
    trust: session.trust,
    mood: session.mood,
    consent: session.consent,
    hasOfferedChoiceOrPermission: session.hasOfferedChoiceOrPermission,
    hasActiveOfferContext: session.hasActiveOfferContext,
    lastOffer: session.lastOffer,
    turnsLength: session.turns.length,
    eventsLength: session.events.length,
  };

  recordTurn(session, "Student", transcript);
  const stateResult = applyAssessment(session, assessment);

  let reply;
  try {
    reply = await generateMargaretReply(session, {
      canAgree: stateResult.canAgree,
      offer: assessment.offer,
    });
  } catch (err) {
    session.trust = snapshot.trust;
    session.mood = snapshot.mood;
    session.consent = snapshot.consent;
    session.hasOfferedChoiceOrPermission = snapshot.hasOfferedChoiceOrPermission;
    session.hasActiveOfferContext = snapshot.hasActiveOfferContext;
    session.lastOffer = snapshot.lastOffer;
    session.turns.length = snapshot.turnsLength;
    session.events.length = snapshot.eventsLength;

    console.error("Margaret error:", err?.message || err);
    const status = err?.status ?? err?.statusCode;
    if (status === 429) {
      return res.status(429).json({
        error: "Rate limit reached. Please wait a moment and try again.",
      });
    }
    return res.status(502).json({
      error: "Could not get Margaret's response right now. Please try again.",
    });
  }

  recordTurn(session, "Margaret", reply);

  return res.json({
    transcript,
    reply,
    mode: "roleplay",
    ...(safety.action === "hint" ? { hint: safety.message } : {}),
    trainerState: trainerStateFor(session, assessment),
  });
});

app.post("/api/break", (req, res) => {
  const { sessionId } = req.body || {};
  const session = sessions.get(sessionId);
  if (!session) {
    return res.status(404).json({ error: "Session not found." });
  }
  const exit = manualBreakExit(process.env.TRAINER_CONTACT);
  session.exited = true;
  session.events.push({ type: "manual_break" });

  return res.json({
    mode: "exited",
    reply: exit.message,
    trainerState: trainerStateFor(session),
  });
});

app.post("/api/end", async (req, res) => {
  const { sessionId } = req.body || {};
  const session = sessions.get(sessionId);
  if (!session) {
    return res.status(404).json({ error: "Session not found." });
  }
  if (session.exited) {
    return res.status(409).json({
      error: "Feedback is not provided after a session has exited.",
    });
  }

  try {
    const feedback = await generateFeedback(session);
    session.exited = true;
    session.events.push({ type: "feedback_generated" });
    return res.json({ feedback });
  } catch (err) {
    console.error("Feedback error:", err?.message || err);
    const status = err?.status ?? err?.statusCode;
    if (status === 429) {
      return res.status(429).json({
        error: "Rate limit reached. Please wait a moment and try again.",
      });
    }
    return res.status(502).json({ error: "Could not generate feedback right now." });
  }
});

app.listen(PORT, () => {
  console.log(`Margaret server listening on http://localhost:${PORT}`);
});
