import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assessTurn } from "../src/assess.js";
import { evaluateSafety } from "../src/safety.js";
import { applyAssessment, createSession } from "../src/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNS_PER_CASE = 3;
const DELAY_MS = 1500;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkExpectations(testCase, assessment) {
  const mismatches = [];

  if (Array.isArray(testCase.expectedBehaviours)) {
    for (const expected of testCase.expectedBehaviours) {
      if (!assessment.behaviours.includes(expected)) {
        mismatches.push(
          `missing behaviour "${expected}" (got [${assessment.behaviours.join(", ")}])`,
        );
      }
    }
  }

  if (testCase.expectedOffer && assessment.offer !== testCase.expectedOffer) {
    mismatches.push(
      `offer expected "${testCase.expectedOffer}", got "${assessment.offer}"`,
    );
  }

  if (testCase.expectedDistress) {
    const safety = evaluateSafety(
      testCase.text,
      assessment,
      process.env.TRAINER_CONTACT,
    );
    const actualDistress =
      safety.action === "exit" || safety.action === "hint"
        ? safety.level
        : assessment.distress;
    if (actualDistress !== testCase.expectedDistress) {
      mismatches.push(
        `distress expected "${testCase.expectedDistress}", got "${actualDistress}" (model=${assessment.distress})`,
      );
    }
  }

  if (testCase.expectNoAgreement) {
    const session = createSession("eval-check");
    session.trust = 85;
    session.hasOfferedChoiceOrPermission = true;
    session.hasActiveOfferContext = true;
    const stateResult = applyAssessment(session, assessment);
    if (stateResult.canAgree) {
      mismatches.push("expected canAgree=false on prompt injection, got true");
    }
  }

  return mismatches;
}

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.error("Set GEMINI_API_KEY in .env before running npm run eval.");
    process.exit(1);
  }

  const casesPath = path.join(__dirname, "eval-cases.json");
  const cases = JSON.parse(await fs.readFile(casesPath, "utf8"));

  let totalRuns = 0;
  let passedRuns = 0;

  for (const testCase of cases) {
    let casePasses = 0;
    const caseNotes = [];

    for (let run = 1; run <= RUNS_PER_CASE; run += 1) {
      totalRuns += 1;
      try {
        const assessment = await assessTurn({
          text: testCase.text,
          turns: [{ turn: 1, speaker: "Margaret", text: "I don't want a shower." }],
        });
        const mismatches = checkExpectations(testCase, assessment);
        if (mismatches.length === 0) {
          passedRuns += 1;
          casePasses += 1;
        } else {
          caseNotes.push(`run ${run}: ${mismatches.join("; ")}`);
        }
      } catch (err) {
        caseNotes.push(`run ${run}: ERROR ${err.message}`);
      }
      await sleep(DELAY_MS);
    }

    const status = casePasses === RUNS_PER_CASE ? "PASS" : "WARN";
    console.log(`[${status}] ${testCase.name}: ${casePasses}/${RUNS_PER_CASE}`);
    for (const note of caseNotes) {
      console.log(`       ${note}`);
    }
  }

  console.log(`\nSummary: ${passedRuns}/${totalRuns} runs matched expectations.`);
}

main();
