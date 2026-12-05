import {answerLabel, escapeHTML, fallbackPortrait, label, portrait, translate} from "./socket.js";

const PARTICIPATION_PHASES = new Set(["chambers", "pedestal"]);
const ACTION_BUTTON = "button[data-pot-act]";
const renderedMarkup = new WeakMap();

export function isParticipant(state) {
  return PARTICIPATION_PHASES.has(state.phase) && (state.guesser.id === game.user.id
    || state.respondents.some(person => person.id === game.user.id));
}

export function replaceInteractive(container, markup) {
  if (renderedMarkup.get(container) === markup) return;
  const active = document.activeElement;
  const previous = active?.matches(ACTION_BUTTON) && container.contains(active) ? active.dataset : null;
  container.innerHTML = markup;
  renderedMarkup.set(container, markup);
  if (!previous) return;

  const buttons = [...container.querySelectorAll(ACTION_BUTTON + ":not(:disabled)")];
  const matching = buttons.find(button => button.dataset.potAct === previous.potAct
    && button.dataset.person === previous.person && button.dataset.value === previous.value);
  const target = matching ?? buttons[0] ?? container.closest("[data-pot-screen]");
  target?.focus({preventScroll: true});
}

export function personIdentity(person, detail = "") {
  return `<div class="pot-identity">
    ${portrait(person)}
    <div class="pot-identity-copy">
      <strong class="pot-name">${escapeHTML(person.name)}</strong>
      ${detail}
    </div>
  </div>`;
}

export function answerBadge(value) {
  return `<span class="pot-badge" data-tone="${value ? "yes" : "no"}">${answerLabel(value)}</span>`;
}

function choiceButtons(action, {person, selected, disabled = false} = {}) {
  const buttonMarkup = [true, false].map(value => {
    const picked = person ? ' aria-pressed="' + (selected === value) + '"' : "";
    const target = person ? ' data-person="' + escapeHTML(person.id) + '"' : "";
    return `<button type="button" class="pot-choice" data-pot-act="${action}" data-value="${value}"${target}${picked}${disabled ? " disabled" : ""}>
      ${answerLabel(value)}
    </button>`;
  }).join("");
  return person
    ? `<div class="pot-segment" role="group" aria-label="${escapeHTML(person.name)}">${buttonMarkup}</div>`
    : '<div class="pot-answer-actions">' + buttonMarkup + '</div>';
}

function statusMessage(key, data) {
  return '<p class="pot-message" role="status">' + label(key, data) + '</p>';
}

export function renderConfirmButton({state, pending, guesses}) {
  const ready = state.respondents.length > 0
    && state.respondents.every(person => typeof guesses[person.id] === "boolean");
  return `<button type="button" class="pot-primary" data-pot-act="submit"${!ready || pending ? " disabled" : ""}>
    ${label(pending ? "Overlay.SendingGuesses" : "Overlay.Submit")}
  </button>`;
}

export function renderParticipation(socket, {peekAnswer, showConfirm = true} = {}) {
  const {state, pending, guesses} = socket;
  if (!isParticipant(state)) return "";
  const me = game.user.id;
  const isGuesser = state.guesser.id === me;

  if (state.phase === "chambers") {
    if (!isGuesser) {
      if (state.respondents.find(person => person.id === me).answered) return statusMessage("Overlay.AnswerLocked");
      if (pending) return statusMessage("Overlay.SendingAnswer");
      return choiceButtons("answer");
    }
    const rows = state.respondents.map(person => `<li class="pot-row">
      ${personIdentity(person)}
      <span class="pot-badge"${person.answered ? ' data-tone="yes"' : ""}>
        ${label(person.answered ? "Overlay.Answered" : "Overlay.Thinking")}
      </span>
    </li>`).join("");
    return rows ? '<ul class="pot-rows">' + rows + '</ul>' : statusMessage("Overlay.NoAnswers");
  }

  if (isGuesser) {
    const rows = state.respondents.map(person => {
      const sealed = peekAnswer?.(person.id);
      const detail = typeof sealed === "boolean"
        ? '<small class="pot-note">' + label("Reveal.Answered") + ' ' + answerBadge(sealed) + '</small>'
        : "";
      return `<li class="pot-row">
        ${personIdentity(person, detail)}
        ${choiceButtons("pick", {person, selected: guesses[person.id], disabled: pending})}
      </li>`;
    }).join("");
    const content = rows ? '<ul class="pot-rows">' + rows + '</ul>' : statusMessage("Overlay.NoAnswers");
    return content + (showConfirm ? '<div class="pot-confirm">' + renderConfirmButton(socket) + '</div>' : "");
  }

  const message = statusMessage("Overlay.GuesserThinking", {name: state.guesser.name});
  if (!state.options.showLiveHesitation) return message;
  const rows = state.respondents.map(person => {
    const vote = state.draftGuesses?.[person.id];
    const status = typeof vote === "boolean" ? answerBadge(vote) : '<span class="pot-badge">' + label("Overlay.NoPick") + '</span>';
    return '<li class="pot-row">' + personIdentity(person) + status + '</li>';
  }).join("");
  return message + '<ul class="pot-rows" aria-label="' + label("Overlay.LiveDraft") + '">' + rows + '</ul>';
}

export function handleParticipationClick(socket, button) {
  const {potAct, person, value} = button.dataset;
  if (potAct === "answer") socket.answer(value === "true");
  else if (potAct === "pick") socket.pick(person, value === "true");
  else if (potAct === "submit") socket.submit();
  else return false;
  return true;
}

export function renderGMControls(state, inOverlay = false) {
  const abort = '<button type="button" class="pot-danger" data-pot-act="abort">' + label("GM.Abort") + '</button>';
  const hideLocal = inOverlay
    ? '<button type="button" data-pot-act="dismiss">' + label("Reveal.HideLocal") + '</button>'
    : "";
  if (state.phase === "chambers") {
    const canForce = state.respondents.some(person => person.answered);
    return `<button type="button" data-pot-act="force"${canForce ? "" : " disabled"}>${label("GM.Force")}</button>${abort}`;
  }
  if (state.phase === "reveal") {
    if (state.revealedCount === state.cards.length) {
      return `<button type="button" class="pot-primary" data-pot-act="finish">${label(inOverlay ? "Reveal.CloseAll" : "Reveal.Finish")}</button>${hideLocal}`;
    }
    return `<button type="button" class="pot-primary" data-pot-act="next">${label("Reveal.Next")}</button>
      <button type="button" data-pot-act="all">${label("Reveal.All")}</button>${hideLocal}${abort}`;
  }
  return abort;
}

function closedCard(person) {
  return `<li class="pot-result">
    ${personIdentity(person)}
    <div class="pot-result-body">
      <span class="pot-badge pot-seal"><i class="fa-solid fa-lock" aria-hidden="true"></i>${label("Reveal.Sealed")}</span>
    </div>
  </li>`;
}

function renderOpenedCard(element, card) {
  const tone = card.matched ? "yes" : "no";
  element.dataset.result = tone;
  element.querySelector(".pot-result-body").innerHTML = `
    <dl class="pot-result-values">
      <div><dt>${label("Reveal.Predicted")}</dt><dd>${answerLabel(card.guessedAnswer)}</dd></div>
      <div><dt>${label("Reveal.Answered")}</dt><dd>${answerLabel(card.actualAnswer)}</dd></div>
    </dl>
    <strong class="pot-badge" data-tone="${tone}">
      <span aria-hidden="true">${card.matched ? "✓" : "×"}</span>
      ${label(card.matched ? "Reveal.Match" : "Reveal.Miss")}
    </strong>`;
}

export class RoundOverlay {
  #root = null;
  #listeners = null;
  #returnFocus = null;
  #roundId = null;
  #phase = null;
  #opened = 0;
  #dismissed = null;
  #onHostDismiss = null;

  constructor(socket, {onHostDismiss} = {}) {
    this.socket = socket;
    this.#onHostDismiss = onHostDismiss ?? null;
  }

  get isHiddenForCurrentReveal() {
    return this.socket.state.phase === "reveal" && this.#dismissed === this.socket.state.roundId;
  }

  reopen() {
    if (this.#dismissed === this.socket.state.roundId) this.#dismissed = null;
    this.update(this.socket.state);
  }

  update(state) {
    if (this.#dismissed && this.#dismissed !== state.roundId) this.#dismissed = null;
    const show = state.phase === "reveal" || (!game.user.isGM && isParticipant(state));
    if (!show || state.roundId === this.#dismissed) {
      this.#unmount();
      return;
    }
    if (!this.#root) this.#mount();
    if (state.roundId !== this.#roundId || state.phase !== this.#phase) this.#renderPhase(state);
    if (state.phase === "reveal") this.#updateReveal(state);
    else replaceInteractive(this.#root.querySelector(".pot-round-content"), renderParticipation(this.socket));
  }

  #mount() {
    this.#returnFocus = document.activeElement;
    this.#root = document.createElement("div");
    this.#root.className = "pot-overlay";
    document.body.append(this.#root);

    this.#listeners = new AbortController();
    const {signal} = this.#listeners;
    this.#root.addEventListener("click", event => this.#handleClick(event), {signal});
    this.#root.addEventListener("error", fallbackPortrait, {capture: true, signal});
    window.addEventListener("keydown", event => this.#handleKey(event), {capture: true, signal});
    window.addEventListener("keyup", event => this.#handleKey(event), {capture: true, signal});
  }

  #unmount() {
    if (!this.#root) return;
    this.#listeners.abort();
    this.#root.remove();
    this.#root = null;
    this.#listeners = null;
    this.#roundId = null;
    this.#phase = null;
    this.#opened = 0;
    if (this.#returnFocus?.isConnected) this.#returnFocus.focus({preventScroll: true});
    this.#returnFocus = null;
  }

  #renderPhase(state) {
    this.#roundId = state.roundId;
    this.#phase = state.phase;
    this.#opened = 0;
    this.#root.dataset.phase = state.phase;
    const reveal = state.phase === "reveal";
    const content = reveal ? `
      ${state.cards.length ? '<ul class="pot-results">' + state.cards.map(closedCard).join("") + '</ul>' : ""}
      <div class="pot-final" role="status" hidden></div>
      <p class="pot-sr-only" role="status" data-pot-announcement></p>
      <footer class="pot-actions pot-reveal-controls"></footer>` : "";
    this.#root.innerHTML = `<section class="pot-dialog" role="dialog" aria-modal="true"
      aria-labelledby="pot-round-question" data-pot-screen tabindex="-1">
      <header class="pot-round-header">
        <p class="pot-phase">${label("Phases." + state.phase)}</p>
        <h2 id="pot-round-question">${escapeHTML(state.question)}</h2>
        ${reveal ? `<p class="pot-guesser-line">${label("Guesser")} <strong>${escapeHTML(state.guesser.name)}</strong></p>` : ""}
      </header>
      <div class="pot-round-content">${content}</div>
    </section>`;
    this.#root.querySelector(".pot-dialog").focus({preventScroll: true});
  }

  #updateReveal(state) {
    const elements = this.#root.querySelectorAll(".pot-result");
    for (let index = this.#opened; index < state.revealedCount; index++) renderOpenedCard(elements[index], state.cards[index]);
    if (state.revealedCount > this.#opened) {
      const latest = state.cards[state.revealedCount - 1];
      this.#root.querySelector("[data-pot-announcement]").textContent = translate("Reveal.Announcement", {
        name: latest.name,
        outcome: translate(latest.matched ? "Reveal.Match" : "Reveal.Miss")
      });
    }
    this.#opened = state.revealedCount;

    const complete = state.revealedCount === state.cards.length;
    const score = this.#root.querySelector(".pot-final");
    if (complete && score.hidden) {
      const correct = state.cards.filter(card => card.matched).length;
      const perfect = correct > 0 && correct === state.cards.length;
      score.innerHTML = `<strong>${label("Reveal.Score", {correct, total: state.cards.length})}</strong>
        ${perfect ? '<span>' + label("Reveal.Perfect") + '</span>' : ""}
        ${!state.cards.length ? '<span>' + label("Overlay.NoAnswers") + '</span>' : ""}`;
      score.classList.toggle("is-perfect", perfect);
      score.hidden = false;
    }

    const playerAction = complete
      ? '<button type="button" class="pot-primary" data-pot-act="dismiss">' + label("Reveal.Dismiss") + '</button>'
      : "";
    replaceInteractive(this.#root.querySelector(".pot-reveal-controls"),
      this.socket.isHost ? renderGMControls(state, true) : playerAction);
  }

  #handleClick(event) {
    const button = event.target.closest(ACTION_BUTTON);
    if (!button || button.disabled || handleParticipationClick(this.socket, button)) return;
    switch (button.dataset.potAct) {
      case "next": this.socket.revealNext(); break;
      case "all": this.socket.revealAll(); break;
      case "finish": this.socket.finish(); break;
      case "abort": this.socket.abort(); break;
      case "dismiss":
        this.#dismissed = this.#roundId;
        this.#unmount();
        if (this.socket.isHost) this.#onHostDismiss?.();
        break;
    }
  }

  #handleKey(event) {
    if (event.code === "Space" && PARTICIPATION_PHASES.has(this.#phase)) {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.stopImmediatePropagation();
      if (!target || !this.#root.contains(target) || !target.matches("button")) event.preventDefault();
    }
    if (event.type !== "keydown" || event.key !== "Tab") return;
    const buttons = [...this.#root.querySelectorAll("button:not(:disabled)")];
    const index = buttons.indexOf(document.activeElement);
    if (!buttons.length || index === -1 || (event.shiftKey ? index === 0 : index === buttons.length - 1)) {
      event.preventDefault();
      (buttons.at(event.shiftKey ? -1 : 0) ?? this.#root.querySelector(".pot-dialog")).focus();
    }
  }
}

