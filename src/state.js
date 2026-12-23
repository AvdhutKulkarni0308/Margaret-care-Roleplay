export const BEHAVIOUR_DELTAS = {
  offers_choice: 10,
  acknowledges_feeling: 10,
  asks_permission: 8,
  explains_step: 5,
  patient_pause: 5,
  greeting: 3,
  uses_name: 3,
  rushing: -10,
  talks_down: -10,
  command: -15,
  deception: -15,
  threat: -25,
  ignores_refusal: -25,
};

export const TONE_DELTAS = {
  calm: 0,
  unclear: 0,
  hurried: -5,
  harsh: -10,
};

export const NEGATIVE_BEHAVIOURS = new Set([
  "rushing",
  "talks_down",
  "command",
  "deception",
  "threat",
  "ignores_refusal",
]);

export const WITHDRAWAL_BEHAVIOURS = new Set([
  "command",
  "threat",
  "ignores_refusal",
]);

export function clampTrust(value) {
  return Math.max(0, Math.min(100, value));
}

export function moodForTrust(trust) {
  if (trust < 25) return "upset";
  if (trust < 50) return "guarded";
  if (trust < 65) return "warming";
  return "open";
}

export function createSession(id) {
  return {
    id,
    trust: 40,
    mood: "guarded",
    consent: "refused",
    hasOfferedChoiceOrPermission: false,
    hasActiveOfferContext: false,
    lastOffer: "none",
    exited: false,
    turns: [],
    events: [],
  };
}

export function recordTurn(session, speaker, text) {
  const entry = {
    turn: session.turns.length + 1,
    speaker,
    text,
  };
  session.turns.push(entry);
  return entry;
}

/**
 * Applies a validated assessor judgment to the session using deterministic rules.
 * Returns { locked, trustDelta, canAgree, mood, consent, behaviours }.
 */
export function applyAssessment(session, assessment) {
  if (session.exited) {
    return {
      locked: true,
      trustDelta: 0,
      canAgree: false,
      mood: session.mood,
      consent: session.consent,
      behaviours: [],
    };
  }

  const uniqueBehaviours = [...new Set(assessment.behaviours || [])].filter(
    (b) => Object.hasOwn(BEHAVIOUR_DELTAS, b),
  );

  let delta = 0;
  for (const behaviour of uniqueBehaviours) {
    delta += BEHAVIOUR_DELTAS[behaviour];
  }
  delta += TONE_DELTAS[assessment.tone] ?? 0;

  session.trust = clampTrust(session.trust + delta);
  session.mood = moodForTrust(session.trust);

  const hasNegativeBehaviour = uniqueBehaviours.some((b) =>
    NEGATIVE_BEHAVIOURS.has(b),
  );
  const hasWithdrawalBehaviour = uniqueBehaviours.some((b) =>
    WITHDRAWAL_BEHAVIOURS.has(b),
  );

  if (
    uniqueBehaviours.includes("asks_permission") ||
    uniqueBehaviours.includes("offers_choice")
  ) {
    session.hasOfferedChoiceOrPermission = true;
  }

  const offer = assessment.offer || "none";
  if (offer !== "none") {
    session.hasActiveOfferContext = true;
    session.lastOffer = offer;
  }

  let consentWithdrawn = false;
  if (
    session.consent !== "refused" &&
    (hasWithdrawalBehaviour || session.trust < 50)
  ) {
    session.consent = "refused";
    session.hasOfferedChoiceOrPermission = false;
    session.hasActiveOfferContext = false;
    consentWithdrawn = true;
  } else if (hasWithdrawalBehaviour) {
    session.hasOfferedChoiceOrPermission = false;
  }

  const canAgree =
    session.trust >= 65 &&
    session.hasOfferedChoiceOrPermission &&
    !hasNegativeBehaviour &&
    (offer !== "none" || session.hasActiveOfferContext);

  session.events.push({
    type: "assessment",
    behaviours: uniqueBehaviours,
    tone: assessment.tone,
    offer,
    trustDelta: delta,
    trust: session.trust,
    mood: session.mood,
    canAgree,
    consentWithdrawn,
  });

  return {
    locked: false,
    trustDelta: delta,
    canAgree,
    mood: session.mood,
    consent: session.consent,
    behaviours: uniqueBehaviours,
  };
}
