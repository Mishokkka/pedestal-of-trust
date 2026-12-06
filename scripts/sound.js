import {MODULE_ID, setting} from "./socket.js";

export const CUSTOM_SOUND_SETTINGS = Object.freeze({
  roundStart: "customSoundRoundStart",
  answerLock: "customSoundAnswerLock",
  phaseShift: "customSoundPhaseShift",
  revealMatch: "customSoundMatch",
  revealMiss: "customSoundMiss"
});

// Each voice is [frequency, offset, duration, level, waveform].
const SOUNDS = {
  roundStart: [
    [130.81, 0, 0.94, 0.12, "sine"], [196, 0.04, 0.8, 0.08, "sine"], [311.13, 0.08, 0.68, 0.037, "triangle"]
  ],
  answerLock: [
    [783.99, 0, 0.16, 0.064, "sine"], [1174.66, 0.03, 0.19, 0.029, "sine"]
  ],
  phaseShift: [
    [329.63, 0, 0.32, 0.072, "sine"], [440, 0.095, 0.36, 0.058, "sine"], [659.25, 0.19, 0.44, 0.046, "sine"]
  ],
  revealMatch: [
    [523.25, 0, 0.57, 0.081, "sine"], [659.25, 0.045, 0.64, 0.055, "sine"],
    [783.99, 0.09, 0.72, 0.051, "sine"], [1046.5, 0.16, 0.65, 0.033, "sine"]
  ],
  revealMiss: [
    [146.83, 0, 0.58, 0.105, "sine"], [155.56, 0.023, 0.44, 0.055, "triangle"],
    [98, 0.07, 0.48, 0.053, "sine"]
  ]
};

function currentVolume() {
  if (setting("muteLocal")) return 0;
  const volume = Number(setting("volume"));
  return volume > 0 ? volume : 0;
}

async function play(name) {
  const context = game.audio?.interface;
  let volume = currentVolume();
  if (!volume || context?.state !== "running") return;
  const src = setting(CUSTOM_SOUND_SETTINGS[name])?.trim();
  if (src) {
    try {
      const sound = new foundry.audio.Sound(src, {context});
      await sound.load();
      if (sound.failed || !sound.loaded) throw new Error("Failed to load sound");
      volume = currentVolume();
      if (!volume || context.state !== "running") return;
      await sound.play({volume, loop: false});
      return;
    } catch (error) {
      console.warn(MODULE_ID + " | " + src, error);
    }
  }
  volume = currentVolume();
  if (!volume || context.state !== "running") return;
  try {
    const now = context.currentTime + 0.012;
    for (const [frequency, offset, duration, level, waveform] of SOUNDS[name]) {
      const start = now + offset;
      const end = start + duration;
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = waveform;
      oscillator.frequency.setValueAtTime(frequency, start);
      envelope.gain.setValueAtTime(0.00001, start);
      envelope.gain.linearRampToValueAtTime(level * volume, start + Math.min(0.055, duration * 0.25));
      envelope.gain.exponentialRampToValueAtTime(0.00001, end);
      oscillator.connect(envelope);
      envelope.connect(context.gainNode ?? context.destination);
      oscillator.addEventListener("ended", () => {
        oscillator.disconnect();
        envelope.disconnect();
      }, {once: true});
      oscillator.start(start);
      oscillator.stop(end + 0.015);
    }
  } catch (error) {
    console.warn(MODULE_ID, error);
  }
}

export function playRoundSounds(state, previous, {quiet} = {}) {
  if (quiet || state.phase === "idle") return;
  const newRound = state.roundId !== previous.roundId;
  if (state.phase === "reveal") {
    const from = !newRound && previous.phase === "reveal" ? previous.revealedCount : 0;
    if (state.revealedCount > from) {
      const opened = state.cards.slice(from, state.revealedCount);
      void play(opened.every(card => card.matched) ? "revealMatch" : "revealMiss");
    }
    return;
  }
  const me = game.user.id;
  const respondent = state.respondents.find(person => person.id === me);
  if (!game.user.isGM && state.guesser.id !== me && !respondent) return;
  if (state.phase === "chambers") {
    if (newRound) void play("roundStart");
    else if (respondent?.answered && !previous.respondents?.find(person => person.id === me)?.answered) {
      void play("answerLock");
    }
  } else if (newRound || previous.phase !== "pedestal") {
    void play("phaseShift");
  }
}
