import { callInteraction } from "./gemini.js";
import { FEEDBACK_SYSTEM } from "./prompts.js";

export function normalizeQuoteText(text) {
  return (text || "")
    .toLowerCase()
    .replace(/[“”‘’]/g, '"')
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Checks quoted substrings in feedback against actual student turns.
 * Removes any line whose quote does not appear in the student transcript.
 */
export function verifyFeedbackQuotes(feedbackText, studentTurns) {
  const corpus = normalizeQuoteText(
    (studentTurns || []).map((t) => t.text).join(" "),
  );

  const lines = (feedbackText || "").split(/\r?\n/);
  const verifiedLines = [];

  for (const line of lines) {
    const matches = [...line.matchAll(/["“]([^"”]+)["”]/g)];
    if (matches.length === 0) {
      verifiedLines.push(line);
      continue;
    }

    const allQuotesValid = matches.every((match) => {
      const normalizedQuote = normalizeQuoteText(match[1]);
      if (!normalizedQuote || normalizedQuote === "not observed") {
        return true;
      }
      return corpus.includes(normalizedQuote);
    });

    if (allQuotesValid) {
      verifiedLines.push(line);
    }
  }

  return verifiedLines.join("\n").trim();
}

export async function generateFeedback(session) {
  const transcriptLines = session.turns.map(
    (t) => `Turn ${t.turn} (${t.speaker}): ${t.text}`,
  );
  const studentTurns = session.turns.filter((t) => t.speaker === "Student");

  const { text } = await callInteraction({
    label: "feedback",
    systemInstruction: FEEDBACK_SYSTEM,
    input: `Transcript:\n${transcriptLines.join("\n")}`,
    temperature: 0.2,
  });

  const verified = verifyFeedbackQuotes(text, studentTurns);
  return verified || "Communication\nnot observed\n\nConsent\nnot observed\n\nDignity\nnot observed";
}
