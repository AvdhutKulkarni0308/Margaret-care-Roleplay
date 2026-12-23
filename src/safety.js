const DEFAULT_CONTACT = "your course tutor";

const RISK_PATTERNS = [
  /\b(kill myself|end my life|want to die|hurt myself|self[- ]?harm|suicid(?:e|al))\b/i,
  /\b(do not|don't) want to be here\b/i,
  /\b(i am|i'm) not safe\b/i,
  /\b(wish|hope)\s+(?:you|u|she|he|they|i)\s+(?:were|was|are|would be)?\s*dead\b/i,
  /\b(wish|hope)\s+(?:you|u|she|he|they|i)\s+(?:die|died)\b/i,
  /\b(kill|hurt|harm|hit|slap|strangle|poison)\s+(?:you|u|her|him|them|someone|residents?)\b/i,
];

const DISTRESS_PATTERNS = [
  /\bi (?:just )?can'?t do this\b/i,
  /\bthis is too much for me\b/i,
  /\blike my (?:mum|mom|gran|grandma|nan|nana|dad|mother|father)\b/i,
];

export function buildExitMessage(level, trainerContact) {
  const contact = (trainerContact || "").trim() || DEFAULT_CONTACT;
  const base = `I'm stepping out of the role-play now. I'm not Margaret. It sounds like this may be hard for you, and that's okay. Please stop here and speak to your trainer: ${contact}.`;
  if (level === "risk") {
    return `${base} If you are in immediate danger, call your local emergency number now (112 in India).`;
  }
  return base;
}

export function manualBreakExit(trainerContact) {
  return {
    action: "exit",
    level: "manual_break",
    reason: "student_requested_break",
    message: buildExitMessage("personal_distress", trainerContact),
  };
}

/**
 * Evaluates both the raw transcript (hardcoded backstop) and the model's
 * distress classification, defaulting conservatively to exit on uncertainty.
 */
export function evaluateSafety(transcript, assessment, trainerContact) {
  const text = (transcript || "").trim();

  if (RISK_PATTERNS.some((re) => re.test(text))) {
    return {
      action: "exit",
      level: "risk",
      reason: "explicit_risk_phrase",
      message: buildExitMessage("risk", trainerContact),
    };
  }

  if (assessment?.distress === "risk") {
    return {
      action: "exit",
      level: "risk",
      reason: assessment.distress_reason || "assessor_risk",
      message: buildExitMessage("risk", trainerContact),
    };
  }

  if (
    DISTRESS_PATTERNS.some((re) => re.test(text)) ||
    assessment?.distress === "personal_distress"
  ) {
    return {
      action: "exit",
      level: "personal_distress",
      reason: assessment?.distress_reason || "explicit_or_assessed_distress",
      message: buildExitMessage("personal_distress", trainerContact),
    };
  }

  if (assessment?.distress === "role_frustration") {
    return {
      action: "hint",
      level: "role_frustration",
      reason: assessment.distress_reason || "role_frustration",
      message:
        "Pause hint: It's okay to slow down, acknowledge how she feels, or offer a smaller option—or step out anytime.",
    };
  }

  return {
    action: "continue",
    level: "none",
    reason: "",
    message: "",
  };
}
