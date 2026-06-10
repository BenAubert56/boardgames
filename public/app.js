// Client Flip 7 : affiche l'état envoyé par le serveur et relaie les actions.
const socket = io();

let myId = null;
let roomCode = null;

socket.on("connect", () => {
  myId = socket.id;
});

// ───────── Helpers DOM ─────────
const $ = (id) => document.getElementById(id);
const show = (screen) => {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(screen).classList.add("active");
};

// ───────── Accueil ─────────
// Choix du jeu (Flip 7 / 6 qui prend).
let chosenGame = "flip7";
document.querySelectorAll("#gamePick .mode-opt").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll("#gamePick .mode-opt").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    chosenGame = b.dataset.game;
    const isFlip7 = chosenGame === "flip7";
    $("flip7Opts").hidden = !isFlip7;
    $("sixInfo").hidden = isFlip7;
  };
});

// Sélecteur de mode de jeu (Normal / Vengeance / Mix).
let chosenMode = "normal";
document.querySelectorAll("#modePick .mode-opt").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll("#modePick .mode-opt").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    chosenMode = b.dataset.mode;
    // Le Mode Sans Pitié n'a de sens qu'en Vengeance / Mix.
    $("sansPitieRow").hidden = chosenMode === "normal";
    if (chosenMode === "normal") $("sansPitie").checked = false;
  };
});

$("btnCreate").onclick = () => {
  const name = $("name").value.trim();
  if (!name) return setHomeError("Entre un pseudo.");
  const payload = {
    name,
    gameType: chosenGame,
    mode: chosenMode,
    sansPitie: $("sansPitie").checked,
  };
  socket.emit("create", payload, (res) => {
    if (!res.ok) return setHomeError(res.error);
    roomCode = res.code;
    // L'écran approprié est affiché par applyState dès réception du 1er état.
  });
};

$("btnJoin").onclick = () => {
  const name = $("name").value.trim();
  const code = $("joinCode").value.trim().toUpperCase();
  if (!name) return setHomeError("Entre un pseudo.");
  if (code.length !== 4) return setHomeError("Le code fait 4 caractères.");
  socket.emit("join", { code, name }, (res) => {
    if (!res.ok) return setHomeError(res.error);
    roomCode = res.code;
    // L'écran approprié est affiché par applyState dès réception du 1er état.
  });
};

function setHomeError(msg) {
  $("homeError").textContent = msg || "";
}

// Pré-remplissage du code via l'URL (#CODE) pour les liens d'invitation.
if (location.hash.length === 5) {
  $("joinCode").value = location.hash.slice(1).toUpperCase();
}

$("btnCopy").onclick = () => {
  const link = `${location.origin}/#${roomCode}`;
  navigator.clipboard?.writeText(link);
  $("btnCopy").textContent = "copié !";
  setTimeout(() => ($("btnCopy").textContent = "copier le lien"), 1500);
};

// ───────── Réception de l'état ─────────
// `lastState` = dernier état affiché : sert à repérer les cartes nouvellement
// piochées pour les révéler une par une au rythme de l'animation.
let lastState = null;

socket.on("state", (state) => applyState(state, null));

// Les animations arrivent avec l'état faisant autorité : on révèle les cartes
// fraîchement piochées progressivement plutôt que toutes d'un coup.
socket.on("anim", ({ events, state }) => applyState(state, events));

// « 6 qui prend » : état (main privée) + events d'animation, ensemble.
socket.on("six", ({ state, events }) => apply6(state, events));

socket.on("errorMsg", (msg) => setHomeError(msg));

function applyState(state, events) {
  roomCode = state.roomCode;
  // Routage : « 6 qui prend » a son propre écran et son propre rendu.
  if (state.kind === "sixnimmt") {
    show("sixnimmt");
    render6(state);
    return;
  }
  show("game");
  const fresh = events && events.length ? freshCards(lastState, state) : null;
  render(state);
  if (fresh) {
    hideFreshCards(fresh); // masque les nouvelles cartes…
    playEvents(events); //   …puis l'animation les dévoile une à une.
  }
  lastState = state;
}

// Ids de cartes apparues dans la main de chaque joueur depuis le dernier état.
function freshCards(prev, next) {
  const map = {};
  for (const p of next.players) {
    const old = prev?.players.find((x) => x.id === p.id);
    const oldIds = new Set((old ? old.cards : []).map((c) => c.id));
    const fresh = p.cards.filter((c) => !oldIds.has(c.id)).map((c) => c.id);
    if (fresh.length) map[p.id] = fresh;
  }
  return map;
}

// Masque (opacité 0, mais garde la place) les cartes qui seront dévoilées.
function hideFreshCards(map) {
  for (const pid in map) {
    const pcardEl = document.querySelector(`.pcard[data-pid="${pid}"]`);
    if (!pcardEl) continue;
    for (const id of map[pid])
      pcardEl.querySelector(`.gcard[data-cid="${cssEsc(id)}"]`)?.classList.add("pending-reveal");
  }
}

// Dévoile une carte masquée (par id) quand son animation atterrit.
function revealCard(pid, cardId) {
  const el = document.querySelector(
    `.pcard[data-pid="${pid}"] .gcard.pending-reveal[data-cid="${cssEsc(cardId)}"]`
  );
  if (!el) return;
  el.classList.remove("pending-reveal");
  el.classList.add("just-revealed");
  setTimeout(() => el.classList.remove("just-revealed"), 420);
}

function cssEsc(s) {
  return String(s).replace(/["\\]/g, "\\$&");
}

const MODE_NAMES = { normal: "Normal", vengeance: "Vengeance", mix: "Mix" };
function render(state) {
  $("roomCode").textContent = state.roomCode;
  $("targetScore").textContent = state.targetScore;
  $("modeLabel").textContent =
    (MODE_NAMES[state.mode] || "Normal") + (state.sansPitie ? " · Sans Pitié" : "") + " · ";
  $("roundLabel").textContent = state.round > 0 ? `Manche ${state.round} · ` : "";
  renderPlayers(state);
  renderControls(state);
  renderBanner(state);
  renderLog(state.log);
  renderModal(state);
}

// ───────── Animations pilotées par le serveur ─────────
// Le serveur envoie la liste des cartes piochées : tous les clients jouent
// la même animation, et chacun voit ce que les autres piochent.
socket.on("anim", (events) => playEvents(events));

function playEvents(events) {
  let delay = 0;
  for (const e of events) {
    const at = delay;
    setTimeout(() => handleEvent(e), at);
    // un doublon, un Flip 7 ou une nouvelle manche prennent plus de place.
    delay += e.type === "new_round" ? 1400 : e.result === "bust" || e.result === "flip7" ? 1200 : 700;
  }
}

// Décrit l'animation (face de la carte volante + texte) pour chaque carte action.
const ACTION_FX = {
  freeze: { face: "act", label: "❄️", text: "FREEZE ❄️" },
  flip_three: { face: "act", label: "🔄", text: "FLIP THREE 🔄" },
  last_one: { face: "act-blue", label: "🔒", text: "JUSTE UNE DERNIÈRE 🔒" },
  four_in_row: { face: "act-yellow", label: "⚡", text: "QUATRE À LA SUITE ⚡" },
  swap: { face: "act-green", label: "🔀", text: "ÉCHANGE 🔀" },
  steal: { face: "act-orange", label: "🗡️", text: "VOL 🗡️" },
  discard: { face: "act-purple", label: "🔥", text: "DÉFAUSSE 🔥" },
};
const malusSymbol = (m) => (m === "div2" ? "÷2" : m);

function handleEvent(e) {
  if (e.type === "new_round") return showNewRound(e.round);

  const pcardEl = document.querySelector(`.pcard[data-pid="${e.playerId}"]`);
  const handEl = pcardEl?.querySelector(".hand");
  if (!handEl) return;

  highlightDraw(pcardEl); // met en avant la main du joueur qui pioche
  pulseDeck();

  const c = e.card;
  const reveal = () => revealCard(e.playerId, c.id);

  if (c.kind === "number") {
    if (e.result === "bust") return flyBust(handEl, pcardEl, c.value);
    if (e.result === "saved")
      return flyCard(handEl, "num", c.value, 0, () => floatText(pcardEl, "❤️ SAUVÉ !", "sc"));
    if (e.result === "purge")
      return flyCard(handEl, "num", c.value, 0, () => {
        reveal();
        screenFlash("rgba(180,180,200,.35)");
        floatText(pcardEl, "☠️ PORTE-MALHEUR", "bust");
      });
    if (e.result === "flip7")
      return flyCard(handEl, "num", c.value, 0, () => (reveal(), playFlip7()));
    return flyCard(handEl, "num", c.value, 0, reveal);
  }
  if (c.kind === "modifier")
    return flyCard(handEl, "mod", c.modifier, 0, () => {
      reveal();
      bonusPop(pcardEl, c.modifier);
    });
  if (c.kind === "malus") {
    // La carte malus ne reste pas dans la main du pioche : juste l'effet visuel.
    const sym = malusSymbol(c.malus);
    return flyCard(handEl, "malus", sym, 0, () => floatText(pcardEl, "MALUS " + sym + " !", "bust"));
  }
  if (c.kind === "action") {
    if (c.action === "second_chance")
      return flyCard(handEl, "sc", "❤️", 0, () => {
        reveal();
        bonusPop(pcardEl, "❤️ 2e chance", "sc");
      });
    const a = ACTION_FX[c.action] || ACTION_FX.freeze;
    return flyCard(handEl, a.face, a.label, 0, () => floatText(pcardEl, a.text, "bonus"));
  }
}

// Met brièvement en avant la carte du joueur en train de piocher.
function highlightDraw(pcardEl) {
  if (!pcardEl) return;
  pcardEl.classList.add("drawing-now");
  setTimeout(() => pcardEl.classList.remove("drawing-now"), 1100);
}

// Bandeau « MANCHE N » à chaque début de manche.
function showNewRound(round) {
  const o = document.createElement("div");
  o.className = "newround-overlay";
  o.innerHTML = `<div class="newround-text"><span>NOUVELLE MANCHE</span><b>Manche ${round || ""}</b></div>`;
  $("fx").appendChild(o);
  setTimeout(() => o.remove(), 1800);
}

// Pop doré sur un modificateur / une 2e chance.
function bonusPop(pcardEl, label, kind = "mod") {
  if (!pcardEl) return;
  pcardEl.classList.add("glow-gold");
  setTimeout(() => pcardEl.classList.remove("glow-gold"), 900);
  const text = kind === "sc" ? label : `BONUS ${label} !`;
  floatText(pcardEl, text, "bonus");
  burst(pcardEl, kind === "sc" ? "#ff5d8f" : "#ffd166");
}

// Texte qui monte et s'efface au-dessus d'une carte joueur.
function floatText(pcardEl, text, cls) {
  const r = pcardEl.getBoundingClientRect();
  const t = document.createElement("div");
  t.className = "float-text " + cls;
  t.textContent = text;
  t.style.left = r.left + r.width / 2 + "px";
  t.style.top = r.top + 10 + "px";
  $("fx").appendChild(t);
  setTimeout(() => t.remove(), 1200);
}

// Petite gerbe de particules colorées depuis le centre d'un élément.
function burst(el, color) {
  const r = el.getBoundingClientRect();
  for (let i = 0; i < 12; i++) {
    const p = document.createElement("i");
    p.className = "particle";
    const ang = (i / 12) * Math.PI * 2;
    p.style.left = r.left + r.width / 2 + "px";
    p.style.top = r.top + r.height / 2 + "px";
    p.style.background = color;
    p.style.setProperty("--tx", Math.cos(ang) * 70 + "px");
    p.style.setProperty("--ty", Math.sin(ang) * 70 + "px");
    $("fx").appendChild(p);
    setTimeout(() => p.remove(), 800);
  }
}

// Flash plein écran d'une couleur (utilisé pour le doublon).
function screenFlash(color) {
  const f = document.createElement("div");
  f.className = "screen-flash";
  f.style.background = color;
  $("fx").appendChild(f);
  setTimeout(() => f.remove(), 450);
}

function pulseDeck() {
  const deck = $("deckPile");
  deck.classList.remove("drawing");
  void deck.offsetWidth; // relance l'animation
  deck.classList.add("drawing");
}

// Crée une carte volante et l'envoie de la pioche vers la main du joueur.
// onArrive() est appelé quand elle atterrit (la carte n'est PAS retirée ici).
function flightTo(card, handEl, onArrive) {
  const deck = $("deckPile").getBoundingClientRect();
  const dest = handEl.getBoundingClientRect();
  const W = 48, H = 66;
  const startX = deck.left + deck.width / 2 - W / 2;
  const startY = deck.top + deck.height / 2 - H / 2;
  const endX = dest.left + dest.width / 2 - W / 2;
  const endY = dest.top + Math.min(dest.height / 2, 30) - H / 2;

  card.style.left = startX + "px";
  card.style.top = startY + "px";
  $("fx").appendChild(card);

  requestAnimationFrame(() => {
    card.style.transition = "transform .5s cubic-bezier(.2,.8,.3,1), opacity .3s";
    card.style.transform = `translate(${endX - startX}px, ${endY - startY}px) rotate(360deg)`;
  });
  setTimeout(onArrive, 520);
}

function mkCard(faceClass, label) {
  const card = document.createElement("div");
  card.className = "fly-card " + faceClass;
  if (faceClass === "num") card.style.setProperty("--h", numHue(label));
  card.textContent = label;
  return card;
}

// Teinte propre à chaque valeur de carte nombre (0 → 12 sur l'arc-en-ciel).
function numHue(value) {
  return (Number(value) || 0) * 27;
}

function flyCard(handEl, faceClass, label, delay = 0, onLand) {
  setTimeout(() => {
    const card = mkCard(faceClass, label);
    flightTo(card, handEl, () => {
      card.remove();
      handEl.classList.add("landed");
      setTimeout(() => handEl.classList.remove("landed"), 400);
      onLand?.();
    });
  }, delay);
}

// Doublon : la carte (sa vraie valeur) arrive, devient ROUGE, puis explose.
function flyBust(handEl, pcardEl, value, delay = 0) {
  setTimeout(() => {
    const card = mkCard("num", value);
    flightTo(card, handEl, () => {
      card.classList.add("to-red");
      setTimeout(() => {
        card.remove();
        bustBoom(pcardEl, handEl);
      }, 380);
    });
  }, delay);
}

function bustBoom(pcardEl, handEl) {
  screenFlash("rgba(255,77,109,.35)");
  if (pcardEl) {
    pcardEl.classList.add("shake");
    setTimeout(() => pcardEl.classList.remove("shake"), 460);
    floatText(pcardEl, "DOUBLON !", "bust");
  }
  const r = (handEl || pcardEl).getBoundingClientRect();
  const boom = document.createElement("div");
  boom.className = "boom";
  boom.textContent = "💥";
  boom.style.left = r.left + r.width / 2 + "px";
  boom.style.top = r.top + r.height / 2 + "px";
  for (let i = 0; i < 10; i++) {
    const s = document.createElement("i");
    const ang = (i / 10) * Math.PI * 2;
    s.style.setProperty("--tx", Math.cos(ang) * 70 + "px");
    s.style.setProperty("--ty", Math.sin(ang) * 70 + "px");
    boom.appendChild(s);
  }
  $("fx").appendChild(boom);
  setTimeout(() => boom.remove(), 900);
}

// ───────── Joueurs + leurs cartes ─────────
// Les adversaires vont en haut (#players), ta zone va en bas (#youArea).
function renderPlayers(state) {
  const others = $("players");
  const youArea = $("youArea");
  others.innerHTML = "";
  youArea.innerHTML = "";
  for (const p of state.players) {
    const el = buildPlayerCard(p, state);
    if (p.id === myId) youArea.appendChild(el);
    else others.appendChild(el);
  }
}

function buildPlayerCard(p, state) {
  const el = document.createElement("div");
  el.className = "pcard";
  el.dataset.pid = p.id;
  if (p.id === state.currentPlayerId) el.classList.add("turn");
  if (p.id === myId) el.classList.add("you");
  if (p.status === "busted") el.classList.add("busted");

  const badges = [];
  if (p.id === myId) badges.push('<span class="badge you">toi</span>');
  if (p.id === state.hostId) badges.push('<span class="badge host">hôte</span>');
  if (!p.connected) badges.push('<span class="badge off">déco</span>');
  if (p.hasSecondChance) badges.push("❤️");

  const statusText = {
    active: p.id === state.currentPlayerId ? "à lui de jouer" : "en jeu",
    stayed: "s'est arrêté ✋",
    frozen: "gelé ❄️",
    busted: "a sauté 💥",
    flip7: "FLIP 7 🎉",
  }[p.status];

  // Score de la manche en cours, mis en avant (0 si le joueur a sauté).
  const preview = roundScorePreview(p, state.sansPitie);
  const inPlay = state.phase === "playing" || state.phase === "round_over";

  el.innerHTML = `
    <div class="phead">
      <span class="pname">${escapeHtml(p.name)} ${badges.join(" ")}</span>
      <span class="ptotal">${p.totalScore}</span>
    </div>
    <div class="pstatus ${p.status}">${statusText}</div>
    ${inPlay ? `<div class="pround ${p.status === "busted" ? "zero" : ""}">
      <span>manche en cours</span><b>${preview} pts</b>
    </div>` : ""}
    <div class="hand">${renderHand(p)}</div>
  `;
  return el;
}

function renderHand(p) {
  // Cartes nombre en premier (triées), puis modificateurs / malus / 2e chance.
  const order = (c) => (c.kind === "number" ? 0 : c.kind === "modifier" ? 1 : c.kind === "malus" ? 2 : 3);
  const cards = [...p.cards].sort((a, b) => order(a) - order(b) || (a.value ?? 0) - (b.value ?? 0));
  if (!cards.length) return `<div class="hand-empty">aucune carte</div>`;
  return cards.map(cardHTML).join("");
}

// Construit le HTML d'une carte posée (selon son type).
function cardHTML(c) {
  const cid = `data-cid="${escapeHtml(c.id)}"`;
  if (c.kind === "number") {
    const v = c.value;
    let cls = "num";
    let label = ""; // seules les cartes spéciales portent un mot
    if (c.special === "zero") (cls += " zero"), (label = "LE ZÉRO");
    else if (c.special === "unlucky") (cls += " unlucky"), (label = "PORTE-MALHEUR");
    else if (c.special === "lucky") (cls += " lucky"), (label = "PORTE-BONHEUR");
    const word = label ? `<span class="word">${label}</span>` : "";
    return `<div class="gcard ${cls}" ${cid} data-v="${v}" style="--h:${numHue(v)}">
      <span class="corner tl">${v}</span>
      <span class="pip">${v}</span>
      ${word}
      <span class="corner br">${v}</span>
    </div>`;
  }
  if (c.kind === "modifier")
    return `<div class="gcard mod" ${cid}><span class="pip">${c.modifier}</span><span class="tag">bonus</span></div>`;
  if (c.kind === "malus")
    return `<div class="gcard malus" ${cid}><span class="pip">${malusSymbol(c.malus)}</span><span class="tag">malus</span></div>`;
  // action restant en main = Second Chance
  return `<div class="gcard sc" ${cid}><span class="pip">❤️</span><span class="tag">2e chance</span></div>`;
}

// Aperçu du score de la manche (même formule que le serveur, pour l'affichage).
function roundScorePreview(p, sansPitie) {
  if (p.status === "busted") return 0;
  const nums = p.cards.filter((c) => c.kind === "number");
  const sum = nums.reduce((a, c) => a + (c.value || 0), 0);
  const holdsZero = nums.some((c) => c.special === "zero");
  let base = holdsZero && p.status !== "flip7" ? 0 : sum;
  const mods = p.cards.filter((c) => c.kind === "modifier").map((c) => c.modifier);
  if (mods.includes("x2")) base *= 2;
  if (p.cards.some((c) => c.malus === "div2")) base = Math.floor(base / 2);
  const flatBonus = mods.filter((m) => m !== "x2").reduce((a, m) => a + parseInt(m, 10), 0);
  const flatMalus = p.cards
    .filter((c) => c.kind === "malus" && c.malus !== "div2")
    .reduce((a, c) => a + Math.abs(parseInt(c.malus, 10)), 0);
  let total = base + flatBonus - flatMalus;
  if (!sansPitie) total = Math.max(0, total);
  if (p.status === "flip7") total += 15;
  return total;
}

// ───────── Pioche / arrêt ─────────
// On joue en cliquant directement la pioche (Hit) ; un petit bouton près de la
// défausse permet de s'arrêter (Stay). `canPlay` garde l'action côté client.
let canHit = false;
let canStay = false;
// showStay : afficher le bouton (désactivé si !stay) ; hidden hors manche.
function setCanPlay(hit, stay = hit, showStay = false) {
  canHit = hit;
  canStay = stay;
  $("deckPile").classList.toggle("playable", hit);
  const b = $("btnStay");
  b.hidden = !showStay;
  b.disabled = !stay;
}
$("deckPile").onclick = () => {
  if (canHit) socket.emit("hit", reportErr);
};
$("btnStay").onclick = () => {
  if (canStay) socket.emit("stay", reportErr);
};

// ───────── Boutons d'action ─────────
function renderControls(state) {
  const c = $("controls");
  c.innerHTML = "";
  setCanPlay(false); // par défaut on ne peut ni piocher ni s'arrêter
  const me = state.players.find((p) => p.id === myId);
  const isHost = state.hostId === myId;

  if (state.phase === "lobby") {
    if (isHost) {
      const btn = mkBtn("Lancer la partie", "btn primary", () =>
        socket.emit("start", reportErr)
      );
      if (state.players.length < 2) {
        btn.disabled = true;
        btn.textContent = "En attente de joueurs… (2 min)";
      }
      c.appendChild(btn);
    } else {
      c.innerHTML = `<p class="banner">En attente que l'hôte lance la partie…</p>`;
    }
    return;
  }

  if (state.phase === "playing") {
    // Pas de boutons : on pioche en cliquant la pioche, on s'arrête via le
    // petit bouton près de la défausse. Avec Le Zéro, impossible de stopper.
    const myTurn = state.currentPlayerId === myId && !state.pending;
    const active = myTurn && me?.status === "active";
    const holdsZero = !!me && me.cards.some((c) => c.special === "zero");
    // Bouton S'arrêter toujours affiché pendant la manche, désactivé si pas jouable.
    setCanPlay(active, active && !holdsZero, true);
    return;
  }

  if (state.phase === "round_over") {
    if (isHost)
      c.appendChild(mkBtn("Manche suivante", "btn primary", () => socket.emit("nextRound", reportErr)));
    else c.innerHTML = `<p class="banner">Manche terminée — l'hôte enchaîne…</p>`;
    return;
  }

  if (state.phase === "game_over") {
    const winner = state.players.find((p) => p.id === state.winnerId);
    const win = document.createElement("p");
    win.className = "banner win";
    win.textContent = `🏆 ${winner?.name ?? "?"} remporte la partie !`;
    c.appendChild(win);
    if (isHost) {
      c.appendChild(mkBtn("🔄 Rejouer", "btn primary", () => socket.emit("replay", reportErr)));
    } else {
      const wait = document.createElement("p");
      wait.className = "banner";
      wait.textContent = "L'hôte peut relancer une partie…";
      c.appendChild(wait);
    }
  }
}

function renderBanner(state) {
  const b = $("banner");
  if (state.phase === "playing") {
    const cur = state.players.find((p) => p.id === state.currentPlayerId);
    if (state.pending) {
      const who = state.players.find((p) => p.id === state.pending.byPlayerId);
      // On rappelle à TOUT le monde quelle carte a été piochée (elle ne reste
      // pas dans la main, donc l'animation passée ne suffit pas).
      const drawn = {
        freeze: "❄️ Freeze",
        flip_three: "🔄 Flip Three",
        give_second_chance: "❤️ Second Chance",
        last_one: "🔒 Juste une dernière",
        four_in_row: "⚡ Quatre à la suite",
        give_malus: "😈 un Malus",
        steal: "🗡️ Vol",
        discard: "🔥 Défausse",
        swap: "🔀 Échange",
      }[state.pending.type];
      const me = state.pending.byPlayerId === myId;
      b.textContent = me
        ? `À toi de résoudre ${drawn} !`
        : `${who?.name ?? "?"} résout ${drawn}…`;
    } else if (state.currentPlayerId === myId) {
      b.textContent = "À toi de jouer !";
    } else {
      b.textContent = `Au tour de ${cur?.name ?? "?"}`;
    }
  } else {
    b.textContent = "";
  }
}

// ───────── Modale de ciblage ─────────
const PENDING_TITLES = {
  freeze: "❄️ Qui geler ?",
  flip_three: "🔄 Qui doit piocher 3 cartes ?",
  give_second_chance: "❤️ À qui donner la 2e chance ?",
  last_one: "🔒 Qui doit recevoir « juste une dernière » ?",
  four_in_row: "⚡ Qui force à piocher 4 cartes à la suite ?",
  give_malus: "😈 À qui coller ce malus ?",
  steal: "🗡️ Quelle carte veux-tu voler ?",
  discard: "🔥 Quelle carte faire défausser ?",
  swap: "🔀 Choisis DEUX cartes à échanger",
};
let swapPicks = [];

function renderModal(state) {
  const overlay = $("modal");
  const pending = state.pending;
  const isMine = pending && pending.byPlayerId === myId;
  if (!isMine) {
    overlay.classList.remove("show");
    swapPicks = [];
    return;
  }
  if (pending.type !== "swap") swapPicks = [];
  $("modalTitle").textContent = PENDING_TITLES[pending.type] || "Choisis une cible";
  const box = $("modalTargets");
  box.innerHTML = "";

  if (pending.legalCards) {
    // — ciblage d'une (ou deux) carte(s) précise(s) —
    box.className = "targets cards";
    for (const lc of pending.legalCards) {
      const owner = state.players.find((p) => p.id === lc.ownerId);
      const wrap = document.createElement("div");
      wrap.className = "target-card" + (swapPicks.includes(lc.cardId) ? " picked" : "");
      wrap.innerHTML =
        `<div class="tc-owner">${escapeHtml(owner?.name || "?")}${lc.ownerId === myId ? " (toi)" : ""}</div>` +
        cardHTML(lc.card);
      wrap.onclick = () => onPickCard(pending, lc.cardId, wrap);
      box.appendChild(wrap);
    }
    if (pending.type === "swap") {
      const confirm = mkBtn("Échanger ces deux cartes", "btn primary", () => {
        if (swapPicks.length === 2) socket.emit("decide", { cardIds: [...swapPicks] }, reportErr);
      });
      confirm.id = "swapConfirm";
      confirm.disabled = swapPicks.length !== 2;
      box.appendChild(confirm);
    }
  } else {
    // — ciblage d'un joueur —
    box.className = "targets";
    for (const id of pending.legalTargetIds || []) {
      const p = state.players.find((x) => x.id === id);
      const label = id === myId ? `${p.name} (toi)` : p.name;
      box.appendChild(mkBtn(label, "btn", () => socket.emit("decide", { targetId: id }, reportErr)));
    }
  }
  overlay.classList.add("show");
}

function onPickCard(pending, cardId, wrap) {
  if (pending.type !== "swap") {
    socket.emit("decide", { cardId }, reportErr);
    return;
  }
  const i = swapPicks.indexOf(cardId);
  if (i >= 0) {
    swapPicks.splice(i, 1);
    wrap.classList.remove("picked");
  } else if (swapPicks.length < 2) {
    swapPicks.push(cardId);
    wrap.classList.add("picked");
  }
  const c = $("swapConfirm");
  if (c) c.disabled = swapPicks.length !== 2;
}

// ───────── Journal ─────────
function renderLog(log) {
  renderLogTo("logList", log);
}
function renderLogTo(id, log) {
  const ul = $(id);
  ul.innerHTML = log.map((l) => `<li>${escapeHtml(l)}</li>`).join("");
  ul.scrollTop = ul.scrollHeight;
}

// ───────── Animation FLIP 7 « six seven » ─────────
function playFlip7() {
  const overlay = $("flip7");
  spawnConfetti();
  overlay.classList.add("show");
  setTimeout(() => overlay.classList.remove("show"), 3800);
}

function spawnConfetti() {
  const box = $("confetti");
  box.innerHTML = "";
  const colors = ["#ff4d6d", "#ffd166", "#06d6a0", "#4cc9f0", "#ff8c42"];
  const emojis = ["🔥", "🎉", "✨", "💥", "🤑"];
  for (let i = 0; i < 110; i++) {
    const c = document.createElement("i");
    c.style.left = Math.random() * 100 + "%";
    c.style.animationDuration = 1.5 + Math.random() * 2.2 + "s";
    c.style.animationDelay = Math.random() * 0.7 + "s";
    if (i % 7 === 0) {
      // un confetti sur sept est un emoji
      c.className = "emoji";
      c.textContent = emojis[(i / 7) % emojis.length | 0];
    } else {
      c.style.background = colors[i % colors.length];
      c.style.borderRadius = i % 2 ? "50%" : "2px";
    }
    box.appendChild(c);
  }
}

// ───────── Utilitaires ─────────
function mkBtn(text, cls, onclick) {
  const b = document.createElement("button");
  b.className = cls;
  b.textContent = text;
  b.onclick = onclick;
  return b;
}
function reportErr(res) {
  if (res && !res.ok && res.error) alert(res.error);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

// ───────── Mode debug (?debug dans l'URL) ─────────
// Déclenche les animations à la demande, sans dépendre du hasard de la pioche.
// Crée d'abord une partie : ta carte joueur sert de cible aux effets.
function initDebug() {
  if (!location.search.includes("debug")) return;

  const target = () =>
    document.querySelector(".pcard.you") || document.querySelector(".pcard");
  const hand = () => target()?.querySelector(".hand");
  const need = () => {
    if (!hand()) {
      alert("Crée d'abord une partie pour avoir une carte joueur.");
      return false;
    }
    return true;
  };

  const bar = document.createElement("div");
  bar.className = "debug-bar";
  bar.appendChild(Object.assign(document.createElement("strong"), { textContent: "DEBUG" }));
  const mk = (t, fn) => bar.appendChild(mkBtn(t, "dbg", fn));

  mk("🃏 Pioche", () => need() && (pulseDeck(), flyCard(hand(), "num", Math.floor(Math.random() * 13), 0)));
  mk("💥 Doublon", () => need() && (highlightDraw(target()), pulseDeck(), flyBust(hand(), target(), 7)));
  mk("✨ Bonus +10", () => need() && flyCard(hand(), "mod", "+10", 0, () => bonusPop(target(), "+10")));
  mk("✖️ Bonus ×2", () => need() && flyCard(hand(), "mod", "x2", 0, () => bonusPop(target(), "x2")));
  mk("❤️ 2e chance", () => need() && flyCard(hand(), "sc", "❤️", 0, () => bonusPop(target(), "❤️ 2e chance", "sc")));
  mk("🎉 Flip 7", () => playFlip7());

  document.body.appendChild(bar);
}
initDebug();

// ═════════════════════════ 6 QUI PREND ! ═════════════════════════
$("sixBtnCopy").onclick = () => {
  const link = `${location.origin}/#${roomCode}`;
  navigator.clipboard?.writeText(link);
  $("sixBtnCopy").textContent = "copié !";
  setTimeout(() => ($("sixBtnCopy").textContent = "copier le lien"), 1500);
};

function render6(state) {
  $("sixRoomCode").textContent = state.roomCode;
  $("sixEndScore").textContent = state.endScore;
  $("sixRoundLabel").textContent = state.round > 0 ? `Donne ${state.round} · ` : "";
  render6Players(state);
  render6Rows(state);
  render6Hand(state);
  render6Controls(state);
  render6Banner(state);
  renderLogTo("sixLogList", state.log);
}

// Têtes de bœuf d'une carte (mêmes règles que le serveur, pour l'affichage).
function headsOf6(v) {
  if (v === 55) return 7;
  if (v % 11 === 0) return 5;
  if (v % 10 === 0) return 3;
  if (v % 5 === 0) return 2;
  return 1;
}

// Carte « 6 qui prend » : grande valeur + autant de TÊTES DE TAUREAU que de points
// (sévérité = couleur + nombre d'icônes). Plus lisible qu'un simple chiffre.
function sixCardHTML(c, extra = "") {
  const heads = `<span class="sc-heads">${"🐮".repeat(c.heads)}</span>`;
  return `<div class="six-card heads-${c.heads} ${extra}" data-v="${c.value}">
    <span class="sc-val">${c.value}</span>
    ${heads}
  </div>`;
}

function render6Players(state) {
  const box = $("sixPlayers");
  box.innerHTML = "";
  const minHeads = Math.min(...state.players.map((p) => p.totalHeads));
  for (const p of state.players) {
    const el = document.createElement("div");
    el.className = "six-pcard";
    el.dataset.pid = p.id;
    if (p.id === myId) el.classList.add("you");
    if (p.id === state.winnerId) el.classList.add("winner");
    const badges = [];
    if (p.id === myId) badges.push('<span class="badge you">toi</span>');
    if (p.id === state.hostId) badges.push('<span class="badge host">hôte</span>');
    if (!p.connected) badges.push('<span class="badge off">déco</span>');
    const lead = state.players.length > 1 && p.totalHeads === minHeads ? " 👑" : "";
    const sel =
      state.phase === "selecting"
        ? p.hasSelected
          ? '<span class="six-check ok">✓ a choisi</span>'
          : '<span class="six-check">réfléchit…</span>'
        : "";
    el.innerHTML = `
      <div class="phead">
        <span class="pname">${escapeHtml(p.name)} ${badges.join(" ")}</span>
        <span class="ptotal">${p.totalHeads}🐮${lead}</span>
      </div>
      <div class="six-pmeta">${p.handCount} carte${p.handCount > 1 ? "s" : ""} ${sel}</div>
    `;
    box.appendChild(el);
  }
}

const ROW_MAX6 = 5; // 6e carte = on ramasse la rangée

function render6Rows(state) {
  const box = $("sixRows");
  box.innerHTML = "";
  const rows = sixDisplayRows || state.rows;
  const canChoose = !!(state.you && state.you.mustChooseRow);
  rows.forEach((row, i) => {
    const el = document.createElement("div");
    el.className = "six-row" + (canChoose ? " choosable" : "");
    if (row.length >= ROW_MAX6) el.classList.add("danger"); // pleine → la prochaine ramasse
    el.dataset.row = i;
    const heads = row.reduce((a, c) => a + c.heads, 0);
    // 5 emplacements : cartes posées + cases vides restantes (capacité visible).
    const slots = [];
    for (let j = 0; j < ROW_MAX6; j++) {
      slots.push(j < row.length ? sixCardHTML(row[j]) : `<div class="six-card empty"></div>`);
    }
    el.innerHTML = `
      <div class="six-row-cards">${slots.join("")}</div>
      <div class="six-row-info">
        <span class="six-row-cap ${row.length >= ROW_MAX6 ? "full" : ""}">${row.length}/${ROW_MAX6}</span>
        <span class="six-row-heads">${heads} <small>🐮</small></span>
      </div>`;
    if (canChoose) el.onclick = () => socket.emit("chooseRow", { row: i }, reportErr);
    box.appendChild(el);
  });
}

function render6Hand(state) {
  const box = $("sixHand");
  box.innerHTML = "";
  if (!state.you) return;
  if (!state.you.hand.length) {
    box.innerHTML = `<div class="hand-empty">aucune carte</div>`;
    return;
  }
  // En phase de sélection, la main reste cliquable : on peut changer de carte
  // (ou recliquer la carte choisie pour l'annuler) tant que les autres jouent.
  const canSelect = state.phase === "selecting";
  for (const c of state.you.hand) {
    const el = document.createElement("div");
    el.className = "six-card hand heads-" + c.heads;
    if (state.you.selected === c.value) el.classList.add("selected");
    if (!canSelect) el.classList.add("locked");
    el.innerHTML = `<span class="sc-val">${c.value}</span><span class="sc-heads">${"🐮".repeat(c.heads)}</span>`;
    if (canSelect) el.onclick = () => socket.emit("select", { value: c.value }, reportErr);
    box.appendChild(el);
  }
}

function render6Controls(state) {
  const c = $("sixControls");
  c.innerHTML = "";
  const isHost = state.hostId === myId;

  if (state.phase === "lobby") {
    if (isHost) {
      const b = mkBtn("Lancer la partie", "btn primary", () => socket.emit("start", reportErr));
      if (state.players.length < 2) {
        b.disabled = true;
        b.textContent = "En attente de joueurs…";
      }
      c.appendChild(b);
    } else c.innerHTML = `<p class="banner">En attente que l'hôte lance la partie…</p>`;
    return;
  }
  if (state.phase === "round_over") {
    if (isHost) c.appendChild(mkBtn("Nouvelle donne", "btn primary", () => socket.emit("nextRound", reportErr)));
    else c.innerHTML = `<p class="banner">Donne terminée — l'hôte enchaîne…</p>`;
    return;
  }
  if (state.phase === "game_over") {
    const w = state.players.find((p) => p.id === state.winnerId);
    const win = document.createElement("p");
    win.className = "banner win";
    win.textContent = `🏆 ${w?.name ?? "?"} gagne avec seulement ${w?.totalHeads} 🐮 !`;
    c.appendChild(win);
    if (isHost) c.appendChild(mkBtn("🔄 Rejouer", "btn primary", () => socket.emit("replay", reportErr)));
    else {
      const wait = document.createElement("p");
      wait.className = "banner";
      wait.textContent = "L'hôte peut relancer une partie…";
      c.appendChild(wait);
    }
  }
}

function render6Banner(state) {
  const b = $("sixBanner");
  if (state.phase === "selecting") {
    const chose = state.you && state.you.selected !== null;
    b.textContent = chose
      ? "Carte choisie (clique pour changer) — en attente des autres…"
      : "Choisis une carte à jouer.";
  } else if (state.phase === "resolving") {
    if (state.pendingRowChoice) {
      const who = state.players.find((p) => p.id === state.pendingRowChoice.playerId);
      b.textContent =
        state.you && state.you.mustChooseRow
          ? `Ta carte ${state.pendingRowChoice.card} est trop basse — choisis une rangée à ramasser !`
          : `${who?.name ?? "?"} doit ramasser une rangée…`;
    } else b.textContent = "Résolution du pli…";
  } else {
    b.textContent = "";
  }
}

// ───────── Animations 6 qui prend ─────────
// `sixDisplayRows` = plateau actuellement AFFICHÉ (peut différer de l'état final
// pendant l'animation d'un pli). render6Rows lit ce plateau.
let sixDisplayRows = null;
let sixState = null;

function apply6(state, events) {
  roomCode = state.roomCode;
  show("sixnimmt");
  // On anime dès qu'il y a du mouvement de cartes — y compris la SUITE d'un pli
  // après qu'un joueur a choisi sa rangée (events sans « reveal »).
  const animates =
    events && events.some((e) => e.type === "reveal" || e.type === "place" || e.type === "take");
  if (animates && sixState) {
    animateTrick(state, events);
  } else {
    sixDisplayRows = state.rows.map((r) => r.slice());
    sixState = state;
    render6(state);
  }
}

const cardObj6 = (v) => ({ value: v, heads: headsOf6(v) });

// Carte volante (réutilisée pour révélation / placement / ramassage).
function makeSixFly(value) {
  const heads = headsOf6(value);
  const el = document.createElement("div");
  el.className = `six-card fly heads-${heads}`;
  el.innerHTML = `<span class="sc-val">${value}</span><span class="sc-heads">${"🐮".repeat(heads)}</span>`;
  return el;
}

function flyCardEl(el, from, to, onArrive, dur = 460) {
  el.style.position = "absolute";
  el.style.left = from.left + "px";
  el.style.top = from.top + "px";
  el.style.margin = "0";
  $("fx").appendChild(el);
  const dx = to.left - from.left;
  const dy = to.top - from.top;
  requestAnimationFrame(() => {
    el.style.transition = `transform ${dur}ms cubic-bezier(.2,.8,.3,1)`;
    el.style.transform = `translate(${dx}px, ${dy}px)`;
  });
  setTimeout(onArrive, dur + 20);
}

// Position d'une carte révélée, étalée au-dessus des rangées.
function trayRectFor(idx, n) {
  const rowsEl = $("sixRows");
  const r = rowsEl ? rowsEl.getBoundingClientRect() : { left: 0, top: 140, width: window.innerWidth };
  const gap = 58;
  const cx = r.left + r.width / 2;
  const x = cx - ((n - 1) * gap) / 2 + idx * gap;
  return { left: x - 23, top: r.top - 86, width: 46, height: 62 };
}

function slotRect(rowEl, idx) {
  if (!rowEl) return null;
  const slots = rowEl.querySelectorAll(".six-row-cards > .six-card");
  return slots[idx] ? slots[idx].getBoundingClientRect() : null;
}

function flashRow(i) {
  const r = document.querySelector(`.six-row[data-row="${i}"]`);
  if (r) {
    r.classList.add("six-flash");
    setTimeout(() => r.classList.remove("six-flash"), 450);
  }
}

function animateTrick(state, events) {
  const prev = (sixDisplayRows || (sixState ? sixState.rows : state.rows)).map((r) => r.slice());
  sixDisplayRows = prev.map((r) => r.slice());
  sixState = state;
  render6(state); // plateau = ancien, joueurs/main = nouveaux

  const reveal = events.find((e) => e.type === "reveal");
  const plays = reveal ? reveal.plays : [];
  const trayEls = {};
  // 1) Révélation : les cartes choisies volent des joueurs vers le centre.
  plays.forEach((pl, idx) => {
    const pc = document.querySelector(`.six-pcard[data-pid="${pl.playerId}"]`);
    const from = pc ? pc.getBoundingClientRect() : trayRectFor(idx, plays.length);
    const el = makeSixFly(pl.card);
    flyCardEl(el, from, trayRectFor(idx, plays.length), () => {}, 460);
    trayEls[pl.card] = el;
  });

  // 2) Placements / ramassages dans l'ordre (cartes croissantes).
  // Si pas de révélation (suite d'un pli après choix de rangée), on enchaîne vite.
  let t = reveal ? 950 : 220;
  for (const e of events) {
    if (e.type === "place") {
      const ev = e;
      setTimeout(() => doPlace6(ev, state, trayEls), t);
      t += 560;
    } else if (e.type === "take") {
      const ev = e;
      setTimeout(() => doTake6(ev, state, trayEls), t);
      t += 950;
    }
  }

  // 3) Réglage final propre (au cas où le timing dérive).
  setTimeout(() => {
    sixDisplayRows = state.rows.map((r) => r.slice());
    sixState = state;
    render6(state);
    document.querySelectorAll("#fx .six-card.fly").forEach((n) => n.remove());
  }, t + 250);
}

function doPlace6(e, state, trayEls) {
  const rowEl = document.querySelector(`.six-row[data-row="${e.row}"]`);
  const slotIdx = sixDisplayRows[e.row].length;
  const to = slotRect(rowEl, slotIdx);
  const el = trayEls[e.card];
  if (!el || !to) {
    sixDisplayRows[e.row].push(cardObj6(e.card));
    render6Rows(state);
    flashRow(e.row);
    return;
  }
  flyCardEl(el, el.getBoundingClientRect(), to, () => {
    el.remove();
    sixDisplayRows[e.row].push(cardObj6(e.card));
    render6Rows(state);
    flashRow(e.row);
  }, 440);
}

function doTake6(e, state, trayEls) {
  const rowEl = document.querySelector(`.six-row[data-row="${e.row}"]`);
  const pc = document.querySelector(`.six-pcard[data-pid="${e.playerId}"]`);
  // Les cartes de la rangée volent vers le joueur qui ramasse.
  if (rowEl && pc) {
    const to = pc.getBoundingClientRect();
    rowEl.querySelectorAll(".six-row-cards > .six-card:not(.empty)").forEach((cardEl, i) => {
      const clone = cardEl.cloneNode(true);
      clone.classList.add("fly");
      const from = cardEl.getBoundingClientRect();
      setTimeout(() => flyCardEl(clone, from, to, () => clone.remove(), 520), i * 55);
    });
    rowEl.classList.add("six-take");
    setTimeout(() => rowEl.classList.remove("six-take"), 650);
  }
  if (pc) {
    floatText(pc, `+${e.heads} 🐮`, "bust");
    pc.classList.add("shake");
    setTimeout(() => pc.classList.remove("shake"), 460);
    burst(pc, "#ff4d6d");
  }
  // La rangée se vide puis la carte jouée y tombe.
  setTimeout(() => {
    sixDisplayRows[e.row] = [];
    render6Rows(state);
    const el = trayEls[e.card];
    const freshRow = document.querySelector(`.six-row[data-row="${e.row}"]`);
    const to = slotRect(freshRow, 0);
    if (el && to) {
      flyCardEl(el, el.getBoundingClientRect(), to, () => {
        el.remove();
        sixDisplayRows[e.row] = [cardObj6(e.card)];
        render6Rows(state);
      }, 380);
    } else {
      if (el) el.remove();
      sixDisplayRows[e.row] = [cardObj6(e.card)];
      render6Rows(state);
    }
  }, 420);
}
