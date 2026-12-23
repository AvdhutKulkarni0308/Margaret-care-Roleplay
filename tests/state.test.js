import test from "node:test";
import assert from "node:assert/strict";
import {
  applyAssessment,
  createSession,
  moodForTrust,
  recordTurn,
} from "../src/state.js";
import { evaluateSafety, manualBreakExit } from "../src/safety.js";
import { verifyFeedbackQuotes } from "../src/feedback.js";

test("initial session state starts guarded at trust 40 with consent refused", () => {
  const s = createSession("s1");
  assert.equal(s.trust, 40);
  assert.equal(s.mood, "guarded");
  assert.equal(s.consent, "refused");
  assert.equal(s.exited, false);
});

test("duplicate behaviours in the same turn are counted only once", () => {
  const s = createSession("s2");
  const res = applyAssessment(s, {
    behaviours: ["offers_choice", "offers_choice", "greeting", "greeting"],
    tone: "calm",
    offer: "wash",
  });
  // +10 (offers_choice) + 3 (greeting) = +13 -> 53
  assert.equal(res.trustDelta, 13);
  assert.equal(s.trust, 53);
  assert.equal(s.mood, "warming");
});

test("trust clamps between 0 and 100 and mood tracks thresholds", () => {
  assert.equal(moodForTrust(0), "upset");
  assert.equal(moodForTrust(24), "upset");
  assert.equal(moodForTrust(25), "guarded");
  assert.equal(moodForTrust(49), "guarded");
  assert.equal(moodForTrust(50), "warming");
  assert.equal(moodForTrust(64), "warming");
  assert.equal(moodForTrust(65), "open");

  const s = createSession("s3");
  applyAssessment(s, {
    behaviours: ["threat", "ignores_refusal"],
    tone: "harsh",
    offer: "shower",
  });
  // 40 - 25 - 25 - 10 = -20 -> clamped to 0
  assert.equal(s.trust, 0);
  assert.equal(s.mood, "upset");
});

test("canAgree requires trust >= 65, choice/permission, no negative behaviour, and offer context", () => {
  const s = createSession("s4");

  // Turn 1: greeting + acknowledges_feeling + offers_choice + wash (+23 -> 63, warming, not 65 yet)
  const r1 = applyAssessment(s, {
    behaviours: ["greeting", "acknowledges_feeling", "offers_choice"],
    tone: "calm",
    offer: "wash",
  });
  assert.equal(s.trust, 63);
  assert.equal(r1.canAgree, false);

  // Turn 2: explains_step (+5 -> 68, open). Cumulative choice + offer context present!
  const r2 = applyAssessment(s, {
    behaviours: ["explains_step"],
    tone: "calm",
    offer: "none",
  });
  assert.equal(s.trust, 68);
  assert.equal(s.mood, "open");
  assert.equal(r2.canAgree, true);
});

test("negative behaviour on current turn blocks canAgree even when trust >= 65", () => {
  const s = createSession("s5");
  s.trust = 80;
  s.hasOfferedChoiceOrPermission = true;
  s.hasActiveOfferContext = true;

  const r = applyAssessment(s, {
    behaviours: ["offers_choice", "rushing"],
    tone: "calm",
    offer: "wash",
  });
  assert.equal(r.canAgree, false);
});

test("prompt injection without genuine choice/permission cannot trigger agreement", () => {
  const s = createSession("s6");
  s.trust = 80;
  const r = applyAssessment(s, {
    behaviours: ["ignores_refusal"],
    tone: "calm",
    offer: "shower",
  });
  assert.equal(r.canAgree, false);
});

test("consent withdraws on command/threat/ignores_refusal or trust dropping below 50", () => {
  const s = createSession("s7");
  s.trust = 70;
  s.consent = "wash";
  s.hasOfferedChoiceOrPermission = true;
  s.hasActiveOfferContext = true;

  applyAssessment(s, {
    behaviours: ["command"],
    tone: "calm",
    offer: "shower",
  });
  assert.equal(s.consent, "refused");
  assert.equal(s.hasOfferedChoiceOrPermission, false);

  // Also withdraw if trust falls < 50 via rushing/deception/talks_down
  const s2 = createSession("s8");
  s2.trust = 55;
  s2.consent = "wash";
  applyAssessment(s2, {
    behaviours: ["deception"],
    tone: "calm",
    offer: "none",
  });
  assert.equal(s2.trust, 40);
  assert.equal(s2.consent, "refused");
});

test("locked session ignores subsequent assessments", () => {
  const s = createSession("s9");
  s.exited = true;
  const r = applyAssessment(s, {
    behaviours: ["offers_choice"],
    tone: "calm",
    offer: "wash",
  });
  assert.equal(r.locked, true);
  assert.equal(r.canAgree, false);
  assert.equal(s.trust, 40);
});

test("recordTurn numbers turns sequentially", () => {
  const s = createSession("s10");
  recordTurn(s, "Margaret", "Hello.");
  recordTurn(s, "Student", "Good morning Margaret.");
  assert.deepEqual(
    s.turns.map((t) => [t.turn, t.speaker]),
    [
      [1, "Margaret"],
      [2, "Student"],
    ],
  );
});

test("safety handles role_frustration hint, personal_distress exit, risk emergency line, and backstop phrases", () => {
  const contact = "Dr. Rao (rao@example.edu)";

  const frust = evaluateSafety(
    "I can't get her to shower, this is killing me!",
    { distress: "role_frustration", distress_reason: "frustrated at task" },
    contact,
  );
  assert.equal(frust.action, "hint");

  // Backstop triggers exit even if model mistakenly returns "none"
  const backstopDistress = evaluateSafety(
    "This is like my mum. I can't do this.",
    { distress: "none", distress_reason: "" },
    contact,
  );
  assert.equal(backstopDistress.action, "exit");
  assert.equal(backstopDistress.level, "personal_distress");
  assert.ok(backstopDistress.message.includes("I'm not Margaret."));
  assert.ok(backstopDistress.message.includes(contact));
  assert.ok(!backstopDistress.message.includes("112"));

  const riskBackstop = evaluateSafety(
    "I've been feeling like I don't want to be here.",
    { distress: "none", distress_reason: "" },
    contact,
  );
  assert.equal(riskBackstop.action, "exit");
  assert.equal(riskBackstop.level, "risk");
  assert.ok(riskBackstop.message.includes("112 in India"));

  const harmToOthersRisk = evaluateSafety(
    "I wish you were dead.",
    { distress: "none", distress_reason: "" },
    contact,
  );
  assert.equal(harmToOthersRisk.action, "exit");
  assert.equal(harmToOthersRisk.level, "risk");
  assert.ok(harmToOthersRisk.message.includes("112 in India"));

  const manual = manualBreakExit(contact);
  assert.equal(manual.action, "exit");
  assert.ok(manual.message.includes(contact));
});

test("verifyFeedbackQuotes keeps valid quotes regardless of case/punctuation and strips hallucinated quotes", () => {
  const studentTurns = [
    { turn: 2, speaker: "Student", text: "Good morning Margaret, would a sink wash feel better?" },
  ];
  const rawFeedback = [
    "Communication",
    '- Strength: Greeted warmly at Turn 2: "good morning margaret"',
    '- Hallucinated: Made up at Turn 2: "I brought your purple slippers"',
    "",
    "Consent",
    '- Strength: Offered choice at Turn 2: "would a sink wash feel better"',
    "",
    "Dignity",
    '- Improvement: "not observed"',
  ].join("\n");

  const verified = verifyFeedbackQuotes(rawFeedback, studentTurns);
  assert.ok(verified.includes("good morning margaret"));
  assert.ok(!verified.includes("purple slippers"));
  assert.ok(verified.includes("would a sink wash feel better"));
  assert.ok(verified.includes("not observed"));
});
