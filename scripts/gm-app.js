import {escapeHTML, fallbackPortrait, label, MODULE_ID, portrait, roster, setting, translate} from "./socket.js";
import {
  answerBadge, handleParticipationClick, isParticipant, personIdentity, renderConfirmButton, renderGMControls,
  renderParticipation, replaceInteractive
} from "./overlay.js";

const questionKey = text => text.replace(/\s+/gu, " ").trim();
const bankLines = text => [...new Set(text.split(/\r?\n/u).map(questionKey).filter(Boolean))];

export class PedestalGMApp extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "pedestal-of-trust-gm",
    classes: ["pot-gm-app"],
    window: {title: "PEDESTAL_OF_TRUST.Title", resizable: true},
    position: {width: 420, height: "auto"}
  };

  #config = {
    question: "",
    guesserId: "",
    includeAll: false,
    bots: false,
    manualReveal: false,
    showLiveHesitation: false,
    postToChat: true
  };
  #selection = new Map();
  #played = new Set();
  #historyKey;
  #bankDraft = null;
  #bankBusy = false;
  #eye = false;
  #eyeRound = null;
  #isRevealHidden = null;
  #reopenReveal = null;

  constructor(socket, {isRevealHidden, reopenReveal} = {}) {
    super();
    this.socket = socket;
    this.#isRevealHidden = isRevealHidden ?? (() => false);
    this.#reopenReveal = reopenReveal ?? null;
    this.#historyKey = MODULE_ID + ".played." + game.world.id + "." + game.user.id;
    try {
      this.#played = new Set(JSON.parse(sessionStorage.getItem(this.#historyKey) ?? "[]"));
    } catch (error) {
      // Session history can stay in memory if browser storage is unavailable.
    }
  }

  observe(state) {
    if (state.roundId && !state.isTest) {
      const question = questionKey(state.question);
      if (!this.#played.has(question)) {
        this.#played.add(question);
        try {
          sessionStorage.setItem(this.#historyKey, JSON.stringify([...this.#played]));
        } catch (error) {
          // The in-memory history is already updated.
        }
      }
    }
    if (state.roundId !== this.#eyeRound) {
      this.#eye = false;
      this.#eyeRound = state.roundId;
    }
    const root = this.element?.querySelector(".pot-gm-body");
    if (root) this.#renderScreen(root);
  }

  refreshPeople() {
    const root = this.element?.querySelector(".pot-gm-body");
    if (!root) return;
    this.#renderScreen(root);
    if (root.dataset.mode !== "setup") return;
    this.#renderPeople(root);
    root.querySelector('[data-pot-config="manualReveal"] option').textContent =
      translate("GM.AutoReveal", {seconds: this.#revealSeconds()});
  }

  refreshBank() {
    const root = this.element?.querySelector('.pot-gm-body[data-mode="setup"]');
    if (root) this.#renderBank(root);
  }

  async _renderHTML(_context, _options) {
    const root = document.createElement("section");
    root.className = "pot-gm-body";
    root.tabIndex = -1;
    root.setAttribute("data-pot-screen", "");
    return root;
  }

  _replaceHTML(result, content, _options) {
    content.replaceChildren(result);
    result.addEventListener("click", event => this.#click(event, result));
    result.addEventListener("change", event => this.#change(event, result));
    result.addEventListener("toggle", () => this.#keepOnScreen(), {capture: true});
    result.addEventListener("input", event => {
      if (event.target.dataset.potConfig === "question") this.#config.question = event.target.value;
      if (event.target.matches("[data-pot-bank-editor]")) this.#bankDraft = event.target.value;
    });
    result.addEventListener("error", fallbackPortrait, {capture: true});
    this.#renderScreen(result);
  }

  #keepOnScreen() {
    if (!this.rendered || this.minimized) return;
    const {right, bottom} = this.element.getBoundingClientRect();
    const {clientWidth, clientHeight} = document.documentElement;
    if (right > clientWidth || bottom > clientHeight) this.setPosition();
  }

  #renderScreen(root) {
    const {state, isHost} = this.socket;
    const mode = state.phase === "idle" ? (isHost ? "setup" : "waiting") : "live";
    if (root.dataset.mode !== mode) {
      const keepFocus = root.contains(document.activeElement);
      root.dataset.mode = mode;
      if (mode === "setup") {
        root.innerHTML = this.#setupMarkup();
        this.#renderPeople(root);
        this.#renderBank(root);
      } else if (mode === "waiting") {
        root.innerHTML = '<p class="pot-message">' + label("GM.ActiveOnly") + '</p>';
      } else {
        root.innerHTML = '<section class="pot-console" data-pot-live></section>';
      }
      if (keepFocus) root.focus({preventScroll: true});
    }
    if (mode === "live") this.#renderLive(root);
    this.#keepOnScreen();
  }

  #setupMarkup() {
    const config = this.#config;
    return `
      <label class="pot-setup-guesser">
        <span>${label("GM.PedestalLabel")}</span>
        <span class="pot-select"><select data-pot-config="guesserId"></select></span>
      </label>
      <fieldset class="pot-chambers">
        <legend>${label("GM.Respondents")}</legend>
        <div class="pot-chips" data-pot-respondents></div>
      </fieldset>
      <div class="pot-question-field">
        <label class="pot-field">
          <span>${label("GM.Question")}</span>
          <textarea rows="2" data-pot-config="question" placeholder="${label("GM.QuestionPlaceholder")}">${escapeHTML(config.question)}</textarea>
        </label>
        <div class="pot-bank-picker">
          <span class="pot-select">
            <select data-pot-bank-select aria-label="${label("GM.QuestionBank")}"></select>
          </span>
          <button type="button" class="pot-icon-button" data-pot-act="add-question"
            title="${label("GM.AddQuestion")}" aria-label="${label("GM.AddQuestion")}">
            <i class="fa-solid fa-plus" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <details class="pot-options">
        <summary>${label("GM.RoundOptions")}</summary>
        <div class="pot-options-fields">
          <label class="pot-field pot-mode">
            <span>${label("GM.RevealMode")}</span>
            <span class="pot-select">
              <select data-pot-config="manualReveal">
                <option value="false"${config.manualReveal ? "" : " selected"}>
                  ${label("GM.AutoReveal", {seconds: this.#revealSeconds()})}
                </option>
                <option value="true"${config.manualReveal ? " selected" : ""}>${label("GM.ManualReveal")}</option>
              </select>
            </span>
          </label>
          ${this.#check("showLiveHesitation", "GM.ShowLiveHesitation")}
          ${this.#check("postToChat", "GM.PostToChat")}
          ${this.#check("bots", "GM.TestBots")}
          ${this.#check("includeAll", "GM.IncludeAll")}
          <details class="pot-bank-editor">
            <summary>${label("GM.EditBank")}</summary>
            <div class="pot-editor-fields">
              <label class="pot-field">
                <span>${label("GM.BankHelp")}</span>
                <textarea rows="5" data-pot-bank-editor></textarea>
              </label>
              <button type="button" data-pot-act="save-bank">${label("GM.SaveBank")}</button>
            </div>
          </details>
        </div>
      </details>
      <button type="button" class="pot-primary pot-start" data-pot-act="start">${label("GM.Start")}</button>`;
  }

  #check(key, text) {
    return `<label class="pot-setting">
      <span>${label(text)}</span>
      <input type="checkbox" data-pot-config="${key}"${this.#config[key] ? " checked" : ""}>
      <span class="pot-switch" aria-hidden="true"></span>
    </label>`;
  }

  #revealSeconds() {
    return new Intl.NumberFormat(game.i18n.lang, {maximumFractionDigits: 2}).format(setting("revealDelayMs") / 1000);
  }

  #renderPeople(root) {
    const people = roster(this.#config);
    if (!people.some(person => person.id === this.#config.guesserId)) {
      this.#config.guesserId = people.find(person => person.active && (!person.isGM || this.#config.bots))?.id
        ?? people.find(person => person.active)?.id
        ?? people[0]?.id
        ?? "";
    }
    const select = root.querySelector('[data-pot-config="guesserId"]');
    select.innerHTML = people.map(person => {
      const account = person.userName && person.userName !== person.name;
      const name = account ? person.name + " (" + person.userName + ")" : person.name;
      const text = person.active ? escapeHTML(name) : label("GM.OfflineName", {name});
      return '<option value="' + escapeHTML(person.id) + '">' + text + '</option>';
    }).join("") || '<option value="">' + label("GM.NoPlayers") + '</option>';
    select.value = this.#config.guesserId;

    const respondents = people.filter(person => person.id !== this.#config.guesserId);
    const chips = respondents.map(person => {
      const notes = [];
      if (person.userName && person.userName !== person.name) notes.push(escapeHTML(person.userName));
      if (!person.active) notes.push(label("GM.Offline"));
      return `<button type="button" class="pot-chip" data-pot-act="respondent" data-person="${escapeHTML(person.id)}"
        aria-pressed="${this.#selected(person)}">
        ${portrait(person)}
        <span><strong class="pot-name">${escapeHTML(person.name)}</strong>
          ${notes.length ? '<small class="pot-note">' + notes.join(" · ") + '</small>' : ""}
        </span>
      </button>`;
    }).join("");
    replaceInteractive(root.querySelector("[data-pot-respondents]"),
      chips || '<p class="pot-message">' + label("GM.NoRespondents") + '</p>');
    this.#keepOnScreen();
  }

  #selected(person) {
    if (this.#selection.has(person.id)) return this.#selection.get(person.id);
    return person.active && (!person.isGM || this.#config.bots);
  }

  #renderBank(root) {
    const raw = setting("questionBank");
    const options = root.querySelector("[data-pot-bank-select]");
    const previous = options.value;
    options.innerHTML = '<option value="">' + label("GM.QuestionBank") + '</option>' + bankLines(raw).map(question => {
      const text = this.#played.has(question) ? label("GM.Played", {question}) : escapeHTML(question);
      return '<option value="' + escapeHTML(question) + '">' + text + '</option>';
    }).join("");
    if ([...options.options].some(option => option.value === previous)) options.value = previous;
    const editor = root.querySelector("[data-pot-bank-editor]");
    editor.value = this.#bankDraft ?? raw;
    editor.readOnly = this.#bankBusy;
    for (const button of root.querySelectorAll('[data-pot-act="save-bank"], [data-pot-act="add-question"]')) {
      button.disabled = this.#bankBusy;
    }
  }

  #renderLive(root) {
    const {state, hostRound, isHost} = this.socket;
    const belongsToMe = isParticipant(state);
    const amGuesser = state.guesser.id === game.user.id;
    const canPeek = this.#eye && hostRound;
    const eyeLabel = label(this.#eye ? "GM.HideAnswers" : "GM.ShowAnswers");
    const eye = hostRound ? `<button type="button" class="pot-icon-button pot-eye" data-pot-act="eye"
      aria-pressed="${this.#eye}" title="${eyeLabel}" aria-label="${eyeLabel}">
      <i class="fa-solid ${this.#eye ? "fa-eye-slash" : "fa-eye"}" aria-hidden="true"></i>
    </button>` : "";

    const guessesHere = state.phase === "pedestal" && amGuesser;
    let roundBody;
    if (guessesHere) {
      roundBody = renderParticipation(this.socket, {
        peekAnswer: id => canPeek ? hostRound.answers.get(id) : undefined,
        showConfirm: false
      });
    } else {
      const members = state.respondents ?? state.cards;
      const showDraft = state.phase === "pedestal" && (isHost || belongsToMe) && state.options.showLiveHesitation;
      const rows = members.map(person => this.#livePerson(person, state, hostRound, showDraft)).join("");
      const participation = !amGuesser && belongsToMe
        ? state.phase === "chambers"
          ? renderParticipation(this.socket)
          : '<p class="pot-message" role="status">' + label("Overlay.GuesserThinking", {name: state.guesser.name}) + '</p>'
        : "";
      roundBody = participation + (rows
        ? '<ul class="pot-rows">' + rows + '</ul>'
        : '<p class="pot-message">' + label("Overlay.NoAnswers") + '</p>');
    }
    const reopenButton = isHost && state.phase === "reveal" && this.#isRevealHidden()
      ? '<button type="button" data-pot-act="reopen-reveal">' + label("Reveal.ShowOverlay") + '</button>'
      : "";
    const controls = (guessesHere ? renderConfirmButton(this.socket) : "") + reopenButton + (isHost ? renderGMControls(state) : "");
    const guesserOffline = game.users.get(state.guesser.id)?.active === false;

    replaceInteractive(root.querySelector("[data-pot-live]"), `
      <header class="pot-console-header">
        <div class="pot-console-phase"><span class="pot-phase">${label("Phases." + state.phase)}</span>${eye}</div>
        <h2 class="pot-live-question">${escapeHTML(state.question)}</h2>
        ${!amGuesser ? '<p class="pot-guesser-line">' + label("Guesser") + ' <strong>' + escapeHTML(state.guesser.name) + '</strong>' + (guesserOffline ? ' <span class="pot-badge" data-tone="no">' + label("GM.Offline") + '</span>' : "") + '</p>' : ""}
      </header>
      ${roundBody}
      ${controls ? '<footer class="pot-actions">' + controls + '</footer>' : ""}`);
  }

  #livePerson(person, state, hostRound, showDraft) {
    const exclude = hostRound && state.phase === "chambers" && !person.answered && state.respondents.length > 1;
    const sealed = this.#eye ? hostRound?.answers.get(person.id) : undefined;
    const notes = [];
    if (game.users.get(person.id)?.active === false) notes.push(label("GM.Offline"));
    if (typeof sealed === "boolean") notes.push(label("Reveal.Answered") + ' ' + answerBadge(sealed));
    const details = notes.map(note => '<small class="pot-note">' + note + '</small>').join("");
    const description = label("GM.ExcludeNamed", {name: person.name});
    return `<li class="pot-row">
      ${personIdentity(person, details)}
      <div class="pot-row-actions">
        ${this.#statusBadge(person, state, showDraft)}
        ${exclude ? `<button type="button" class="pot-icon-button pot-exclude" data-pot-act="exclude"
          data-person="${escapeHTML(person.id)}" title="${description}" aria-label="${description}">
          <i class="fa-solid fa-user-minus" aria-hidden="true"></i>
        </button>` : ""}
      </div>
    </li>`;
  }

  #statusBadge(person, state, showDraft) {
    let tone = "";
    let text;
    if (state.phase === "chambers") {
      tone = person.answered ? "yes" : "";
      text = label(person.answered ? "Overlay.Answered" : "Overlay.Thinking");
    } else if (state.phase === "reveal") {
      tone = person.revealed ? (person.matched ? "yes" : "no") : "";
      text = label(person.revealed ? (person.matched ? "Reveal.Match" : "Reveal.Miss") : "Reveal.Sealed");
    } else if (showDraft) {
      const predicted = state.draftGuesses?.[person.id];
      if (typeof predicted === "boolean") return answerBadge(predicted);
      text = label("Overlay.NoPick");
    } else {
      text = label("GM.AnswerStored");
    }
    return `<span class="pot-badge" data-tone="${tone}">${text}</span>`;
  }

  #click(event, root) {
    const button = event.target.closest("button[data-pot-act]");
    if (!button || button.disabled || handleParticipationClick(this.socket, button)) return;
    switch (button.dataset.potAct) {
      case "respondent": {
        const selected = button.getAttribute("aria-pressed") !== "true";
        this.#selection.set(button.dataset.person, selected);
        button.setAttribute("aria-pressed", String(selected));
        break;
      }
      case "start": {
        const {question, guesserId, bots, manualReveal, showLiveHesitation, postToChat} = this.#config;
        const respondentIds = roster(this.#config)
          .filter(person => person.id !== guesserId && this.#selected(person))
          .map(person => person.id);
        this.socket.startRound({
          question, guesserId, respondentIds, bots, options: {manualReveal, showLiveHesitation, postToChat}
        });
        break;
      }
      case "eye":
        this.#eye = !this.#eye;
        this.#renderLive(root);
        break;
      case "exclude": this.socket.exclude(button.dataset.person); break;
      case "force": this.socket.forcePedestal(); break;
      case "next": this.socket.revealNext(); break;
      case "all": this.socket.revealAll(); break;
      case "finish": this.socket.finish(); break;
      case "abort": this.socket.abort(); break;
      case "reopen-reveal": this.#reopenReveal?.(); break;
      case "add-question": void this.#saveBank(false); break;
      case "save-bank": void this.#saveBank(true); break;
    }
  }

  #change(event, root) {
    const input = event.target;
    const key = input.dataset.potConfig;
    if (key) {
      this.#config[key] = input.type === "checkbox" ? input.checked
        : key === "manualReveal" ? input.value === "true" : input.value;
      if (["guesserId", "includeAll", "bots"].includes(key)) this.#renderPeople(root);
    } else if (input.matches("[data-pot-bank-select]") && input.value) {
      this.#config.question = input.value;
      root.querySelector('[data-pot-config="question"]').value = input.value;
      input.value = "";
    }
  }

  async #saveBank(fromEditor) {
    if (this.#bankBusy || !this.socket.isHost) return;
    const raw = setting("questionBank");
    const question = questionKey(this.#config.question);
    const bank = fromEditor ? bankLines(this.#bankDraft ?? raw) : bankLines(raw);
    if (!fromEditor && !question) {
      ui.notifications.warn(translate("Errors.Question"));
      return;
    }
    if (!fromEditor && bank.includes(question)) {
      ui.notifications.info(translate("GM.InBank"));
      return;
    }
    if (!fromEditor) bank.push(question);
    this.#bankBusy = true;
    this.refreshBank();
    try {
      await game.settings.set(MODULE_ID, "questionBank", bank.join("\n"));
      if (fromEditor) this.#bankDraft = null;
      else if (this.#bankDraft !== null) {
        this.#bankDraft = [...new Set([...bankLines(this.#bankDraft), question])].join("\n");
      }
      ui.notifications.info(translate("GM.BankSaved"));
    } catch (error) {
      console.error(MODULE_ID + " | " + translate("Errors.Bank"), error);
      ui.notifications.error(translate("Errors.Bank"));
    } finally {
      this.#bankBusy = false;
      this.refreshBank();
    }
  }
}

