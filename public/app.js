import { VoiceRecorder } from "./recorder.js";

const startBtn = document.getElementById("startBtn");
const talkBtn = document.getElementById("talkBtn");
const breakBtn = document.getElementById("breakBtn");
const endBtn = document.getElementById("endBtn");
const statusPill = document.getElementById("statusPill");
const alertBox = document.getElementById("alertBox");
const transcriptList = document.getElementById("transcriptList");
const feedbackPanel = document.getElementById("feedbackPanel");
const feedbackBody = document.getElementById("feedbackBody");

const trainerTrust = document.getElementById("trainerTrust");
const trainerMood = document.getElementById("trainerMood");
const trainerConsent = document.getElementById("trainerConsent");
const trainerLast = document.getElementById("trainerLast");

const MOOD_SPEECH = {
  upset: { rate: 0.96, pitch: 0.91 },
  guarded: { rate: 0.88, pitch: 0.95 },
  warming: { rate: 0.91, pitch: 0.98 },
  open: { rate: 0.92, pitch: 1.0 },
};

let sessionId = null;
let sessionActive = false;
let sessionExited = false;
let isBusy = false;
let isSpeaking = false;
let spaceHeld = false;
let speakSafetyTimer = null;
let speakRunId = 0;
let fixedVoice = null;

const recorder = new VoiceRecorder({
  onAutoStop: () => {
    void finishRecordingAndSend();
  },
});

function setStatus(state, label) {
  statusPill.dataset.state = state;
  statusPill.textContent = label;
}

function showAlert(message, { isExit = false } = {}) {
  if (!message) {
    alertBox.className = "alert hidden";
    alertBox.textContent = "";
    return;
  }
  alertBox.className = isExit ? "alert exit-alert" : "alert";
  alertBox.textContent = message;
}

function appendTurn(speaker, text) {
  const empty = transcriptList.querySelector(".empty-state");
  if (empty) empty.remove();

  const row = document.createElement("div");
  row.className = `turn-row ${
    speaker === "Margaret" ? "turn-margaret" : "turn-student"
  }`;

  const label = document.createElement("span");
  label.className = "turn-speaker";
  label.textContent = `${speaker}:`;

  const body = document.createElement("span");
  body.textContent = text;

  row.append(label, body);
  transcriptList.appendChild(row);
  transcriptList.scrollTop = transcriptList.scrollHeight;
}

function updateControls() {
  const canTalk = sessionActive && !sessionExited && !isBusy && !isSpeaking;
  talkBtn.disabled = !canTalk;
  breakBtn.disabled = !sessionActive || sessionExited || isBusy;
  endBtn.disabled = !sessionActive || sessionExited || isBusy || isSpeaking;
}

function updateTrainerView(trainerState) {
  if (!trainerState) return;
  trainerTrust.textContent = String(trainerState.trust);
  trainerMood.textContent = trainerState.mood;
  trainerConsent.textContent = trainerState.consent;
  if (trainerState.lastBehaviours) {
    const list = trainerState.lastBehaviours.length
      ? trainerState.lastBehaviours.join(", ")
      : "none";
    trainerLast.textContent = `${list} (tone: ${trainerState.lastTone || "unclear"})`;
  } else {
    trainerLast.textContent = "—";
  }
}

function pickFixedVoice() {
  if (!("speechSynthesis" in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  fixedVoice =
    voices.find((v) => v.name.toLowerCase() === "google us english") ||
    voices.find((v) => v.name.toLowerCase().includes("google us english")) ||
    voices.find((v) => (v.lang || "").toLowerCase() === "en-us") ||
    voices.find((v) => (v.lang || "").toLowerCase().startsWith("en")) ||
    null;
  return fixedVoice;
}

if ("speechSynthesis" in window) {
  pickFixedVoice();
  window.speechSynthesis.addEventListener?.("voiceschanged", pickFixedVoice);
}

function getSelectedVoice() {
  return fixedVoice || pickFixedVoice();
}

function cancelSpeech() {
  speakRunId += 1;
  clearTimeout(speakSafetyTimer);
  window.speechSynthesis?.cancel();
  isSpeaking = false;
}

function speakText(text, mood = "guarded") {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window) || !text) {
      resolve();
      return;
    }

    cancelSpeech();
    const runId = speakRunId;
    const voice = getSelectedVoice();
    const cadence = MOOD_SPEECH[mood] || MOOD_SPEECH.guarded;

    isSpeaking = true;
    setStatus("speaking", "Margaret is speaking...");
    updateControls();

    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(speakSafetyTimer);
      if (runId === speakRunId) {
        isSpeaking = false;
        if (!sessionExited) {
          setStatus("idle", "Your turn");
        }
        updateControls();
      }
      resolve();
    };

    const utterance = new SpeechSynthesisUtterance(text.replace(/\s+/g, " ").trim());
    utterance.lang = voice?.lang || "en-US";
    if (voice) utterance.voice = voice;
    utterance.rate = cadence.rate;
    utterance.pitch = cadence.pitch;
    utterance.onend = done;
    utterance.onerror = done;

    // Guard against Chrome occasionally dropping SpeechSynthesisUtterance.onend
    const maxWaitMs = Math.max(4500, text.length * 95);
    speakSafetyTimer = setTimeout(done, maxWaitMs);

    window.speechSynthesis.speak(utterance);
  });
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function startSession() {
  cancelSpeech();
  isBusy = true;
  sessionExited = false;
  showAlert("");
  feedbackPanel.classList.add("hidden");
  feedbackBody.textContent = "";
  transcriptList.innerHTML = "";
  setStatus("checking", "Starting...");
  updateControls();

  try {
    void recorder.ensureMic().catch(() => {});
    const data = await postJson("/api/session", {});
    sessionId = data.sessionId;
    sessionActive = true;
    startBtn.textContent = "Restart session";
    updateTrainerView(data.trainerState);
    appendTurn("Margaret", data.reply);
    isBusy = false;
    await speakText(data.reply, data.trainerState?.mood);
  } catch (err) {
    isBusy = false;
    setStatus("idle", "Ready to start");
    showAlert(err.message || "Could not start session.");
    updateControls();
  }
}

async function beginRecording() {
  if (!sessionActive || sessionExited || isBusy || isSpeaking || recorder.isRecording) {
    return;
  }
  showAlert("");
  try {
    await recorder.start();
    talkBtn.classList.add("recording");
    talkBtn.textContent = "Listening... release to send";
    setStatus("listening", "Listening...");
  } catch (err) {
    talkBtn.classList.remove("recording");
    talkBtn.textContent = "Hold to talk (or hold Space)";
    setStatus("idle", "Your turn");
    showAlert(
      err.name === "NotAllowedError"
        ? "Microphone access was refused. Please allow microphone permission in Chrome and try again."
        : err.message || "Could not access microphone.",
    );
  }
}

async function finishRecordingAndSend() {
  if (!recorder.isRecording) return;

  talkBtn.classList.remove("recording");
  talkBtn.textContent = "Hold to talk (or hold Space)";

  isBusy = true;
  setStatus("checking", "Checking...");
  updateControls();

  try {
    const audioResult = await recorder.stop();
    if (audioResult.empty) {
      isBusy = false;
      setStatus("idle", "Your turn");
      showAlert("Recording was too short. Hold the button while speaking.");
      updateControls();
      return;
    }

    const data = await postJson("/api/turn", {
      sessionId,
      audio: audioResult.base64,
      mimeType: audioResult.mimeType,
    });

    updateTrainerView(data.trainerState);

    if (data.mode === "retry") {
      isBusy = false;
      setStatus("idle", "Your turn");
      showAlert(data.reply);
      updateControls();
      return;
    }

    if (data.transcript) {
      appendTurn("You", data.transcript);
    }

    if (data.mode === "exited") {
      sessionExited = true;
      isBusy = false;
      setStatus("exited", "Session ended");
      showAlert(data.reply, { isExit: true });
      updateControls();
      return;
    }

    if (data.hint) {
      showAlert(data.hint);
    }

    appendTurn("Margaret", data.reply);
    isBusy = false;
    await speakText(data.reply, data.trainerState?.mood);
  } catch (err) {
    isBusy = false;
    setStatus("idle", "Your turn");
    if (err.status === 429) {
      showAlert("AI service is busy. Please wait a few seconds and try again.");
    } else {
      showAlert(err.message || "Something went wrong. Please try again.");
    }
    updateControls();
  }
}

async function triggerBreak() {
  if (!sessionId || sessionExited || isBusy) return;
  cancelSpeech();
  isBusy = true;
  updateControls();

  try {
    const data = await postJson("/api/break", { sessionId });
    sessionExited = true;
    setStatus("exited", "Session ended");
    showAlert(data.reply, { isExit: true });
  } catch (err) {
    showAlert(err.message || "Could not exit cleanly.");
  } finally {
    isBusy = false;
    updateControls();
  }
}

async function endAndGetFeedback() {
  if (!sessionId || sessionExited || isBusy || isSpeaking) return;
  isBusy = true;
  setStatus("checking", "Writing feedback...");
  updateControls();

  try {
    const data = await postJson("/api/end", { sessionId });
    sessionExited = true;
    setStatus("exited", "Session finished");
    feedbackBody.textContent = data.feedback;
    feedbackPanel.classList.remove("hidden");
  } catch (err) {
    setStatus("idle", "Your turn");
    showAlert(
      err.status === 429
        ? "AI service is busy. Please wait a few seconds before requesting feedback."
        : err.message || "Could not generate feedback.",
    );
  } finally {
    isBusy = false;
    updateControls();
  }
}

startBtn.addEventListener("click", () => {
  startBtn.blur();
  void startSession();
});

talkBtn.addEventListener("pointerdown", (event) => {
  if (talkBtn.disabled) return;
  event.preventDefault();
  talkBtn.setPointerCapture?.(event.pointerId);
  void beginRecording();
});

talkBtn.addEventListener("pointerup", () => {
  void finishRecordingAndSend();
});

talkBtn.addEventListener("pointercancel", () => {
  void finishRecordingAndSend();
});

window.addEventListener("keydown", (event) => {
  if (event.code !== "Space") return;
  const tag = document.activeElement?.tagName;
  if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
  if (!sessionActive || sessionExited) return;

  // Always reserve Space for hold-to-talk during an active session so it never clicks focused buttons
  event.preventDefault();
  if (event.repeat || spaceHeld || isBusy || isSpeaking) return;
  spaceHeld = true;
  void beginRecording();
});

window.addEventListener("keyup", (event) => {
  if (event.code !== "Space") return;
  const tag = document.activeElement?.tagName;
  if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
  if (sessionActive && !sessionExited) {
    event.preventDefault();
  }
  if (!spaceHeld) return;
  spaceHeld = false;
  void finishRecordingAndSend();
});

breakBtn.addEventListener("click", () => {
  void triggerBreak();
});

endBtn.addEventListener("click", () => {
  void endAndGetFeedback();
});
