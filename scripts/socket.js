export const MODULE_ID = "pedestal-of-trust";
export const DEFAULT_REVEAL_DELAY = 1400;
const CHANNEL = "module." + MODULE_ID;
const I18N = "PEDESTAL_OF_TRUST.";
const DEFAULT_PORTRAIT = "icons/svg/mystery-man.svg";
const IDLE = Object.freeze({roundId: null, phase: "idle"});
const DRAFT_DELAY = 150;
const BOTS = [
  {id: "bot-guard", label: "Guard", img: "icons/svg/shield.svg"},
  {id: "bot-ranger", label: "Ranger", img: "icons/svg/target.svg"},
  {id: "bot-mage", label: "Mage", img: "icons/svg/aura.svg"}
];

export function translate(key, data) {
  const path = I18N + key;
  return data ? game.i18n.format(path, data) : game.i18n.localize(path);
}

export function escapeHTML(value) {
  return foundry.utils.escapeHTML(value ?? "");
}

export function label(key, data) {
  return escapeHTML(translate(key, data));
}

export function answerLabel(value) {
  return label(value === true ? "Yes" : value === false ? "No" : "Unanswered");
}

export function setting(key) {
  return game.settings.get(MODULE_ID, key);
}

export function portrait({img}) {
  return '<img class="pot-portrait" src="' + escapeHTML(img || DEFAULT_PORTRAIT) + '" alt="" decoding="async">';
}

export function fallbackPortrait(event) {
  const image = event.target;
  if (image instanceof HTMLImageElement && image.classList.contains("pot-portrait")
    && image.getAttribute("src") !== DEFAULT_PORTRAIT) image.src = DEFAULT_PORTRAIT;
}

function player(user) {
  return {
    id: user.id,
    name: user.character?.name || user.name,
    img: user.character?.img || user.avatar || DEFAULT_PORTRAIT,
    userName: user.name,
    active: user.active,
    isGM: user.isGM
  };
}

function bot({id, label: key, img}) {
  return {id, name: translate("Bots." + key), img, active: true, bot: true};
}

function publicPerson({id, name, img}) {
  return {id, name, img};
}

export function roster({includeAll, bots} = {}) {
  const participants = game.users
    .filter(user => includeAll || (user.active && !user.isGM) || (bots && user.isSelf))
    .map(player);
  if (bots) participants.push(...BOTS.map(bot));
  return participants;
}

function roundParticipant(id, bots) {
  const user = game.users.get(id);
  if (user) return player(user);
  const entry = bots && BOTS.find(candidate => candidate.id === id);
  return entry ? bot(entry) : null;
}

// Keep inline Foundry roll and link syntax inert in player-authored chat text.
function chatText(value) {
  return escapeHTML(value).replaceAll("[", "<span>[</span>").replaceAll("@", "<span>@</span>");
}

function summaryContent(round) {
  const correct = round.cards.filter(card => card.matched).length;
  const rows = round.cards.map(card => {
    const outcome = card.matched ? "match" : "miss";
    return `<li class="pot-chat-result pot-${outcome}">
      <strong><span aria-hidden="true">${card.matched ? "✓" : "✕"}</span> ${chatText(card.name)}</strong>
      <span>${label("Reveal.Guessed")} ${answerLabel(card.guessedAnswer)} ·
        ${label("Reveal.Actual")} ${answerLabel(card.actualAnswer)}</span>
    </li>`;
  }).join("");
  return `<section class="pot-chat">
    <h3>${label("Title")}</h3>
    <p class="pot-chat-question">${chatText(round.question)}</p>
    <p>${label("Guesser")} <strong>${chatText(round.guesser.name)}</strong></p>
    <ul>${rows}</ul>
    <p class="pot-chat-score">${label("Reveal.Score", {correct, total: round.cards.length})}</p>
  </section>`;
}

export class RoundSocket {
  #round = null;
  #state = IDLE;
  #activeGMId = null;
  #onChange = null;
  #advanceTimer = null;
  #revealTimer = null;
  #botTimers = new Set();
  #pendingTimer = null;
  #draftTimer = null;
  #draftDirty = false;
  #lastDraftAt = -Infinity;
  #pending = false;
  #guessesHydrated = false;
  #guesses = {};

  get state() { return this.#state; }
  get guesses() { return this.#guesses; }
  get pending() { return this.#pending; }
  get isHost() { return !!game.users.activeGM?.isSelf; }
  get hostRound() { return this.isHost ? this.#round : null; }

  connect(onChange) {
    this.#onChange = onChange;
    this.#activeGMId = game.users.activeGM?.id ?? null;
    game.socket.on(CHANNEL, (payload, senderId) => this.#receive(payload, senderId));
    game.socket.on("connect", () => {
      if (!this.authorityChanged()) this.#synchronize();
    });
    this.#synchronize();
  }

  authorityChanged() {
    if (!this.#onChange) return false;
    const id = game.users.activeGM?.id ?? null;
    if (id === this.#activeGMId) return false;
    this.#activeGMId = id;
    this.#clearHostTimers();
    this.#round = null;
    this.#acceptState(IDLE, true);
    this.#synchronize();
    return true;
  }

  #synchronize() {
    if (this.isHost) this.#publish();
    else this.#toHost({type: "SYNC_REQUEST"});
  }

  #send(payload, recipients) {
    const self = game.user.id;
    const remote = recipients?.filter(id => id !== self);
    const connected = game.socket.connected !== false;
    if (connected && !recipients) game.socket.emit(CHANNEL, payload);
    else if (connected && remote?.length) {
      // Core 13.351 routes these packets on the server and stamps the sender's user ID.
      game.socket.emit(CHANNEL, payload, {recipients: remote});
    }
    if (!recipients || recipients.includes(self)) {
      this.#receive(payload, self);
      return true;
    }
    return connected;
  }

  #toHost(payload) {
    const host = game.users.activeGM;
    return host ? this.#send(payload, [host.id]) : false;
  }

  #receive(payload, senderId) {
    if (!payload || !senderId) return;
    if (payload.type === "STATE_BROADCAST") {
      if (senderId === game.users.activeGM?.id) this.#acceptState(payload.state, payload.quiet);
      return;
    }
    if (!this.isHost || !game.users.get(senderId)) return;
    const round = this.#round;
    if (payload.type === "SYNC_REQUEST") {
      const state = this.#snapshot(this.#canSeeDraft(round, senderId));
      this.#send({type: "STATE_BROADCAST", state, quiet: true}, [senderId]);
      return;
    }
    if (!round || payload.roundId !== round.id) return;
    if (payload.type === "CHAMBER_ANSWER" && senderId === payload.respondentId) {
      this.#lockAnswer(round, senderId, payload.answer);
    }
    if (round.phase !== "pedestal" || senderId !== round.guesser.id) return;
    if (payload.type === "GUESS_DRAFT") this.#storeDraft(round, payload.guesses);
    if (payload.type === "GUESS_SUBMIT") this.#submitGuesses(round, payload.guesses);
  }

  #snapshot(includeDraft = false) {
    const round = this.#round;
    if (!round) return IDLE;
    const {id: roundId, phase, question, guesser, respondents, options, revealedCount, isTest} = round;
    const state = {roundId, phase, question, guesser: publicPerson(guesser), options: {...options}, isTest};
    if (phase === "reveal") {
      state.revealedCount = revealedCount;
      state.cards = round.cards.map((card, index) => {
        const revealed = index < revealedCount;
        const safeCard = {...publicPerson(card), revealed};
        if (revealed) {
          safeCard.actualAnswer = card.actualAnswer;
          safeCard.guessedAnswer = card.guessedAnswer;
          safeCard.matched = card.matched;
        }
        return safeCard;
      });
    } else {
      state.respondents = respondents.map(person => {
        const entry = publicPerson(person);
        if (phase === "chambers") entry.answered = round.answers.has(person.id);
        return entry;
      });
      if (phase === "pedestal" && includeDraft) state.draftGuesses = {...round.draftGuesses};
    }
    return state;
  }

  #publish() {
    this.#send({type: "STATE_BROADCAST", state: this.#snapshot()});
  }

  #canSeeDraft(round, id) {
    return round?.phase === "pedestal" && round.options.showLiveHesitation
      && (id === game.users.activeGM?.id || round.guesser.id === id || round.respondents.some(person => person.id === id));
  }

  #acceptState(next, quiet) {
    if (!next) return;
    const previous = this.#state;
    const phaseChanged = next.roundId !== previous.roundId || next.phase !== previous.phase;
    if (phaseChanged) {
      this.#clearPending();
      this.#clearDraftTimer();
      this.#draftDirty = false;
      this.#lastDraftAt = -Infinity;
      this.#guessesHydrated = next.phase === "pedestal" && next.guesser.id === game.user.id && Boolean(next.draftGuesses);
      this.#guesses = this.#guessesHydrated ? {...next.draftGuesses} : {};
    } else if (quiet || (next.phase === "chambers"
      && next.respondents.some(person => person.id === game.user.id && person.answered))) {
      this.#clearPending();
    }
    // A public refresh during the pedestal phase must preserve the latest private draft.
    if (!phaseChanged && next.phase === "pedestal" && this.#canSeeDraft(next, game.user.id)
      && !next.draftGuesses && previous.draftGuesses) {
      next = {...next, draftGuesses: previous.draftGuesses};
    }
    if (!phaseChanged && !this.#guessesHydrated && quiet && next.phase === "pedestal"
      && next.guesser.id === game.user.id && next.draftGuesses) {
      this.#guessesHydrated = true;
      this.#guesses = {...next.draftGuesses};
    }
    this.#state = next;
    this.#onChange?.(next, previous, {quiet});
    if (!phaseChanged && quiet && this.#draftDirty && next.phase === "pedestal"
      && next.guesser.id === game.user.id && next.options.showLiveHesitation && !this.#pending) {
      this.#clearDraftTimer();
      this.#sendDraft();
    }
  }

  #refreshLocal() {
    this.#onChange?.(this.#state, this.#state, {quiet: true});
  }

  #clearPending() {
    clearTimeout(this.#pendingTimer);
    this.#pendingTimer = null;
    this.#pending = false;
  }

  #submitAction(payload) {
    this.#pending = true;
    this.#pendingTimer = setTimeout(() => {
      this.#clearPending();
      this.#refreshLocal();
      this.#synchronize();
    }, 3500);
    if (!this.#toHost(payload)) {
      this.#clearPending();
      ui.notifications.warn(translate("Errors.Connection"));
    }
    this.#refreshLocal();
  }

  answer(answer) {
    const state = this.#state;
    const respondent = state.respondents?.find(person => person.id === game.user.id);
    if (state.phase !== "chambers" || !respondent || respondent.answered || this.#pending
      || typeof answer !== "boolean") return;
    this.#submitAction({type: "CHAMBER_ANSWER", roundId: state.roundId, respondentId: respondent.id, answer});
  }

  pick(id, answer) {
    const state = this.#state;
    if (state.phase !== "pedestal" || state.guesser.id !== game.user.id || this.#pending
      || typeof answer !== "boolean" || !state.respondents.some(person => person.id === id)) return;
    this.#guessesHydrated = true;
    this.#guesses = {...this.#guesses, [id]: answer};
    this.#refreshLocal();
    if (!state.options.showLiveHesitation || this.#draftTimer !== null) return;
    const delay = DRAFT_DELAY - (performance.now() - this.#lastDraftAt);
    if (delay <= 0) this.#sendDraft();
    else this.#draftTimer = setTimeout(() => this.#sendDraft(), delay);
  }

  #sendDraft() {
    this.#draftTimer = null;
    const state = this.#state;
    if (state.phase !== "pedestal" || state.guesser.id !== game.user.id || !state.options.showLiveHesitation) {
      this.#draftDirty = false;
      return;
    }
    this.#lastDraftAt = performance.now();
    this.#draftDirty = !this.#toHost({type: "GUESS_DRAFT", roundId: state.roundId, guesses: {...this.#guesses}});
  }

  #clearDraftTimer() {
    clearTimeout(this.#draftTimer);
    this.#draftTimer = null;
  }

  submit() {
    const state = this.#state;
    if (state.phase !== "pedestal" || state.guesser.id !== game.user.id || this.#pending
      || !state.respondents.length
      || !state.respondents.every(person => typeof this.#guesses[person.id] === "boolean")) return;
    this.#clearDraftTimer();
    this.#draftDirty = false;
    this.#submitAction({type: "GUESS_SUBMIT", roundId: state.roundId, guesses: {...this.#guesses}});
  }

  #requireHost() {
    if (this.isHost) return true;
    ui.notifications.warn(translate("Errors.ActiveGM"));
    return false;
  }

  startRound({guesserId, respondentIds, question, bots = false, options = {}} = {}) {
    if (!this.#requireHost()) return false;
    const guesser = roundParticipant(guesserId, bots);
    if (!guesser) {
      ui.notifications.warn(translate("Errors.Guesser"));
      return false;
    }
    const respondents = Array.isArray(respondentIds)
      ? [...new Set(respondentIds)].map(id => roundParticipant(id, bots))
      : [];
    if (!respondents.length || respondents.some(person => !person || person.id === guesser.id)) {
      ui.notifications.warn(translate("Errors.Respondents"));
      return false;
    }
    if (typeof question !== "string" || !question.trim()) {
      ui.notifications.warn(translate("Errors.Question"));
      return false;
    }
    this.#clearHostTimers();
    const round = {
      id: foundry.utils.randomID(),
      phase: "chambers",
      question: question.trim(),
      guesser,
      respondents,
      options: {
        manualReveal: options?.manualReveal === true,
        showLiveHesitation: options?.showLiveHesitation === true,
        postToChat: options?.postToChat !== false
      },
      isTest: Boolean(guesser.bot || respondents.some(person => person.bot)),
      answers: new Map(),
      draftGuesses: {},
      revealedCount: 0,
      chatPosted: false
    };
    this.#round = round;
    this.#publish();
    for (const person of respondents) {
      if (person.bot) this.#scheduleBot(round, "chambers", () => {
        this.#lockAnswer(round, person.id, Math.random() < 0.5);
      });
    }
    return true;
  }

  abort() {
    if (!this.#requireHost()) return false;
    this.#clearHostTimers();
    this.#round = null;
    this.#publish();
    return true;
  }

  #isCurrent(round, phase) {
    return !!round && this.isHost && this.#round === round && round.phase === phase;
  }

  #lockAnswer(round, id, answer) {
    if (!this.#isCurrent(round, "chambers") || typeof answer !== "boolean" || round.answers.has(id)
      || !round.respondents.some(person => person.id === id)) return;
    round.answers.set(id, answer);
    this.#publish();
    this.#scheduleAdvance(round);
  }

  exclude(id) {
    const round = this.hostRound;
    if (!this.#isCurrent(round, "chambers") || round.respondents.length <= 1 || round.answers.has(id)
      || !round.respondents.some(person => person.id === id)) return;
    round.respondents = round.respondents.filter(person => person.id !== id);
    this.#publish();
    this.#scheduleAdvance(round);
  }

  #scheduleAdvance(round) {
    if (this.#advanceTimer !== null || !round.respondents.length
      || !round.respondents.every(person => round.answers.has(person.id))) return;
    this.#advanceTimer = setTimeout(() => {
      this.#advanceTimer = null;
      this.#enterPedestal(round);
    }, 450);
  }

  forcePedestal() {
    const round = this.hostRound;
    if (!this.#isCurrent(round, "chambers") || !round.answers.size) return;
    round.respondents = round.respondents.filter(person => round.answers.has(person.id));
    this.#enterPedestal(round);
  }

  #enterPedestal(round) {
    if (!this.#isCurrent(round, "chambers")) return;
    this.#clearHostTimers();
    round.phase = "pedestal";
    this.#publish();
    if (round.guesser.bot) this.#scheduleBot(round, "pedestal", () => {
      const guesses = Object.fromEntries(round.respondents.map(person => [person.id, Math.random() < 0.5]));
      if (round.options.showLiveHesitation && round.respondents.length) {
        this.#storeDraft(round, guesses);
        this.#scheduleBot(round, "pedestal", () => this.#submitGuesses(round, guesses), 650);
      } else {
        this.#submitGuesses(round, guesses);
      }
    });
  }

  #scheduleBot(round, phase, action, delay = 1000 + Math.random() * 1000) {
    const timer = setTimeout(() => {
      this.#botTimers.delete(timer);
      if (this.#isCurrent(round, phase)) action();
    }, delay);
    this.#botTimers.add(timer);
  }

  #validGuesses(round, guesses) {
    if (!guesses || typeof guesses !== "object" || Array.isArray(guesses)) return false;
    const ids = new Set(round.respondents.map(person => person.id));
    return Object.entries(guesses).every(([id, value]) => ids.has(id) && typeof value === "boolean");
  }

  #storeDraft(round, guesses) {
    if (!this.#isCurrent(round, "pedestal") || !round.options.showLiveHesitation
      || !this.#validGuesses(round, guesses)) return;
    round.draftGuesses = {...guesses};
    const recipients = [...new Set([
      game.user.id,
      ...[round.guesser, ...round.respondents].filter(person => !person.bot).map(person => person.id)
    ])];
    this.#send({type: "STATE_BROADCAST", state: this.#snapshot(true)}, recipients);
  }

  #submitGuesses(round, guesses) {
    if (!this.#isCurrent(round, "pedestal") || !round.respondents.length || !this.#validGuesses(round, guesses)
      || !round.respondents.every(person => Object.hasOwn(guesses, person.id))) return;
    this.#clearHostTimers();
    round.cards = round.respondents.map(person => {
      const actualAnswer = round.answers.get(person.id);
      const guessedAnswer = guesses[person.id];
      return {...person, actualAnswer, guessedAnswer, matched: actualAnswer === guessedAnswer};
    });
    round.phase = "reveal";
    this.#publish();
    this.#continueReveal(round);
  }

  #continueReveal(round) {
    if (round.revealedCount === round.cards.length) {
      void this.#postSummary(round);
    } else if (!round.options.manualReveal) {
      const delay = Number(setting("revealDelayMs")) || DEFAULT_REVEAL_DELAY;
      this.#revealTimer = setTimeout(() => this.#reveal(round, 1), delay);
    }
  }

  #reveal(round, count) {
    if (!this.#isCurrent(round, "reveal") || round.revealedCount === round.cards.length) return;
    clearTimeout(this.#revealTimer);
    this.#revealTimer = null;
    round.revealedCount = Math.min(round.cards.length, round.revealedCount + count);
    this.#publish();
    this.#continueReveal(round);
  }

  revealNext() {
    this.#reveal(this.hostRound, 1);
  }

  revealAll() {
    const round = this.hostRound;
    if (round?.phase === "reveal") this.#reveal(round, round.cards.length);
  }

  finish() {
    if (this.hostRound?.phase !== "reveal") return;
    this.revealAll();
    this.abort();
  }

  #clearHostTimers() {
    clearTimeout(this.#advanceTimer);
    clearTimeout(this.#revealTimer);
    this.#advanceTimer = null;
    this.#revealTimer = null;
    for (const timer of this.#botTimers) clearTimeout(timer);
    this.#botTimers.clear();
  }

  async #postSummary(round) {
    if (!this.#isCurrent(round, "reveal") || !round.options.postToChat || round.chatPosted) return;
    round.chatPosted = true;
    try {
      await CONFIG.ChatMessage.documentClass.create({
        _id: round.id,
        author: game.user.id,
        speaker: {alias: translate("Title")},
        content: summaryContent(round)
      }, {keepId: true});
    } catch (error) {
      console.error(MODULE_ID + " | " + translate("Errors.Chat"), error);
      ui.notifications.error(translate("Errors.Chat"));
    }
  }
}
