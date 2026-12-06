import {DEFAULT_REVEAL_DELAY, MODULE_ID, RoundSocket, translate} from "./socket.js";
import {PedestalGMApp} from "./gm-app.js";
import {isParticipant, RoundOverlay} from "./overlay.js";
import {CUSTOM_SOUND_SETTINGS, playRoundSounds} from "./sound.js";

const INITIAL_QUESTIONS = [
  "Ты действительно доверяешь всем в этой комнате?",
  "Ты доверишь отряду тайну, которая может изменить их мнение о тебе?",
  "Ты вернёшься за товарищем, даже если дверь за вами вот-вот закроется?",
  "Ты поверишь другу на слово, если все улики указывают на него?",
  "Ты согласишься, чтобы отряд выбрал за тебя путь, когда ставки самые высокие?",
  "Ты признаешься отряду в ошибке, даже если никто никогда о ней не узнает?",
  "Ты поделишься последней флягой воды с тем, на кого всё ещё злишься?",
  "Ты сможешь простить товарища, который солгал, чтобы тебя защитить?",
  "Ты останешься с отрядом, если дорога домой откроется только для тебя?",
  "Ты позволишь кому-нибудь из отряда увидеть то, чего боишься сильнее всего?"
].join("\n");

class QuestionBankField extends foundry.data.fields.StringField {
  _toInput(config) {
    return super._toInput({...config, elementType: "textarea"});
  }
}

const socket = new RoundSocket();
let app;
const overlay = new RoundOverlay(socket, {
  onHostDismiss: () => {
    void open().then(() => app?.observe(socket.state));
  }
});

function ensureApp() {
  app ??= new PedestalGMApp(socket, {
    isRevealHidden: () => overlay.isHiddenForCurrentReveal,
    reopenReveal: () => {
      overlay.reopen();
      app?.observe(socket.state);
    }
  });
  return app;
}

async function open() {
  if (!game.user?.isGM) return false;
  ensureApp();
  try {
    if (!app.rendered) await app.render({force: true});
    else {
      if (app.minimized) await app.maximize();
      app.bringToFront();
    }
    return app;
  } catch (error) {
    console.error(MODULE_ID + " | " + translate("Errors.Panel"), error);
    ui.notifications.error(translate("Errors.Panel"));
    return false;
  }
}

function registerSettings() {
  const world = {scope: "world", config: true};
  const refresh = () => app?.refreshPeople();
  const settings = {
    questionBank: {
      ...world,
      type: new QuestionBankField({nullable: false, blank: true}),
      default: INITIAL_QUESTIONS,
      onChange: () => app?.refreshBank()
    },
    revealDelayMs: {
      ...world, type: Number, default: DEFAULT_REVEAL_DELAY, range: {min: 400, max: 10000, step: 100}, onChange: refresh
    },
    volume: {...world, type: Number, default: 0.6, range: {min: 0, max: 1, step: 0.05}},
    muteLocal: {scope: "client", config: true, type: Boolean, default: false}
  };
  for (const key of Object.values(CUSTOM_SOUND_SETTINGS)) {
    settings[key] = {...world, type: String, filePicker: "audio", default: ""};
  }
  for (const [key, config] of Object.entries(settings)) {
    game.settings.register(MODULE_ID, key, {
      name: "PEDESTAL_OF_TRUST.Settings." + key + ".Name",
      hint: "PEDESTAL_OF_TRUST.Settings." + key + ".Hint",
      ...config
    });
  }
}

Hooks.once("init", () => {
  registerSettings();
  game.modules.get(MODULE_ID).api = Object.freeze({
    open,
    abort: () => socket.abort(),
    startRound: config => socket.startRound(config)
  });
});

Hooks.on("getSceneControlButtons", controls => {
  if (!controls?.tokens?.tools || !game.user?.isGM) return;
  controls.tokens.tools[MODULE_ID] = {
    name: MODULE_ID,
    title: "PEDESTAL_OF_TRUST.Title",
    icon: "fa-solid fa-gem",
    order: 90,
    button: true,
    visible: game.user.isGM,
    onChange: (_event, active) => {
      if (active) void open();
    }
  };
});

Hooks.once("ready", () => {
  if (game.user.isGM) ensureApp();
  socket.connect((state, previous, options) => {
    playRoundSounds(state, previous, options);
    overlay.update(state);
    app?.observe(state);
    if (game.user.isGM && isParticipant(state)
      && (state.roundId !== previous.roundId || state.phase !== previous.phase) && !app?.rendered) void open();
  });
});

function refreshUsers() {
  socket.authorityChanged();
  app?.refreshPeople();
}

Hooks.on("userConnected", refreshUsers);
Hooks.on("createUser", refreshUsers);
Hooks.on("updateUser", refreshUsers);
Hooks.on("deleteUser", refreshUsers);
