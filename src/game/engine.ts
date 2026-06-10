// Moteur de jeu Flip 7 — arbitre unique côté serveur.
// Aucune confiance n'est accordée au client : toutes les règles (pioche,
// doublons, cartes action/malus, scores, fin de manche/partie) sont ici.
// Gère les 3 modes : original ("normal"), "vengeance", et "mix" (deck combiné).
import { buildDeck, shuffle } from "./deck.js";
import {
  AnimEvent,
  Card,
  DrawResult,
  GameMode,
  GamePhase,
  MalusType,
  PendingDecision,
  PlayerState,
  PublicCard,
  PublicGameState,
} from "./types.js";

const FLIP7_BONUS = 15;
const FLIP7_COUNT = 7;

interface InternalPlayer extends Omit<PlayerState, "cards"> {
  /** cartes physiquement posées devant le joueur cette manche */
  tableau: Card[];
}

interface ForcedFlip {
  playerId: string;
  remaining: number; // tirages restants
  thenStay: boolean; // Juste une dernière : passe le joueur ensuite
  fourInRow: boolean; // Quatre à la suite : différer les actions/malus
  deferred: Card[]; // cartes action/malus à appliquer après (four_in_row)
}

export class Flip7Game {
  readonly kind = "flip7" as const;
  readonly roomCode: string;
  readonly mode: GameMode;
  readonly sansPitie: boolean;
  hostId: string;
  targetScore: number;
  phase: GamePhase = "lobby";

  private players: InternalPlayer[] = [];
  private deck: Card[] = [];
  private discard: Card[] = [];
  private currentPlayerId: string | null = null;
  private pending: PendingDecision | null = null;
  private pendingCard: Card | null = null; // carte physique à remettre (malus / 2e chance)
  private forcedStack: ForcedFlip[] = [];
  private log: string[] = [];
  private winnerId: string | null = null;
  private startingIndex = 0;
  private roundNumber = 0;
  private events: AnimEvent[] = [];

  constructor(
    roomCode: string,
    hostId: string,
    opts: { mode?: GameMode; sansPitie?: boolean; targetScore?: number } = {}
  ) {
    this.roomCode = roomCode;
    this.hostId = hostId;
    this.mode = opts.mode ?? "normal";
    this.sansPitie = !!opts.sansPitie && this.mode !== "normal";
    this.targetScore = opts.targetScore ?? 200;
  }

  // ───────────────────────── Gestion des joueurs ─────────────────────────

  addPlayer(id: string, name: string): boolean {
    if (this.players.find((p) => p.id === id)) {
      this.players.find((p) => p.id === id)!.connected = true;
      return true;
    }
    if (this.phase !== "lobby") return false;
    if (this.players.length >= 8) return false;
    this.players.push(this.freshPlayer(id, name));
    this.pushLog(`${name} a rejoint la partie.`);
    return true;
  }

  setConnected(id: string, connected: boolean): void {
    const p = this.players.find((p) => p.id === id);
    if (p) p.connected = connected;
  }

  removePlayer(id: string): void {
    if (this.phase === "lobby") {
      this.players = this.players.filter((p) => p.id !== id);
      if (this.hostId === id && this.players.length) this.hostId = this.players[0].id;
    } else {
      this.setConnected(id, false);
    }
  }

  get playerCount(): number {
    return this.players.length;
  }

  private freshPlayer(id: string, name: string): InternalPlayer {
    return {
      id,
      name,
      connected: true,
      totalScore: 0,
      hasSecondChance: false,
      status: "active",
      tableau: [],
    };
  }

  // ───────────────────────── Cycle de partie ─────────────────────────

  startGame(byPlayerId: string): string | null {
    if (byPlayerId !== this.hostId) return "Seul l'hôte peut lancer la partie.";
    if (this.phase !== "lobby") return "La partie est déjà en cours.";
    if (this.players.length < 2) return "Il faut au moins 2 joueurs.";
    this.deck = shuffle(buildDeck(this.mode));
    this.discard = [];
    this.startingIndex = 0;
    this.startRound();
    return null;
  }

  startRound(): void {
    for (const p of this.players) {
      this.recycleTableau(p);
      p.hasSecondChance = false;
      p.status = "active";
    }
    this.pending = null;
    this.pendingCard = null;
    this.forcedStack = [];
    this.winnerId = null;
    this.phase = "playing";
    this.roundNumber++;
    this.currentPlayerId = this.players[this.startingIndex % this.players.length].id;
    this.events.push({ type: "new_round", round: this.roundNumber });
    this.pushLog(`— Manche ${this.roundNumber} — ${this.currentName()} commence.`);
  }

  nextRound(byPlayerId: string): string | null {
    if (byPlayerId !== this.hostId) return "Seul l'hôte peut lancer la manche.";
    if (this.phase !== "round_over") return "Aucune manche à enchaîner.";
    this.startingIndex = (this.startingIndex + 1) % this.players.length;
    this.startRound();
    return null;
  }

  /** Relance une nouvelle partie avec les mêmes joueurs (scores remis à zéro). */
  replay(byPlayerId: string): string | null {
    if (byPlayerId !== this.hostId) return "Seul l'hôte peut relancer la partie.";
    if (this.phase !== "game_over") return "La partie n'est pas terminée.";
    for (const p of this.players) {
      this.recycleTableau(p);
      p.totalScore = 0;
      p.hasSecondChance = false;
      p.status = "active";
    }
    this.deck = [];
    this.discard = [];
    this.pending = null;
    this.pendingCard = null;
    this.forcedStack = [];
    this.winnerId = null;
    this.currentPlayerId = null;
    this.roundNumber = 0;
    this.startingIndex = 0;
    this.phase = "lobby";
    this.log = [];
    this.pushLog("🔄 Nouvelle partie ! En attente du lancement par l'hôte.");
    return null;
  }

  // ───────────────────────── Actions des joueurs ─────────────────────────

  hit(playerId: string): string | null {
    const err = this.ensureTurn(playerId);
    if (err) return err;
    const player = this.byId(playerId)!;
    const card = this.drawCard();
    if (!card) return "Plus de cartes disponibles.";
    this.pushLog(`${player.name} pioche ${this.cardLabel(card)}.`);
    this.resolveCard(player, card);
    this.settle();
    return null;
  }

  stay(playerId: string): string | null {
    const err = this.ensureTurn(playerId);
    if (err) return err;
    const player = this.byId(playerId)!;
    if (this.holdsZero(player)) return "Avec Le Zéro, impossible de stopper !";
    player.status = "stayed";
    this.pushLog(`${player.name} s'arrête et sécurise ses points.`);
    this.settle();
    return null;
  }

  resolveDecision(
    playerId: string,
    choice: { targetId?: string; cardId?: string; cardIds?: string[] }
  ): string | null {
    if (!this.pending) return "Aucune décision en attente.";
    if (this.pending.byPlayerId !== playerId) return "Ce n'est pas à vous de choisir.";
    const d = this.pending;

    // — décisions ciblant une CARTE (steal / discard / swap) —
    if (d.type === "steal" || d.type === "discard" || d.type === "swap") {
      const legalIds = new Set((d.legalCards ?? []).map((c) => c.cardId));
      if (d.type === "swap") {
        const ids = choice.cardIds ?? [];
        if (ids.length !== 2 || ids[0] === ids[1] || !ids.every((id) => legalIds.has(id)))
          return "Sélection invalide (deux cartes différentes).";
        this.pending = null;
        this.applySwap(ids[0], ids[1]);
      } else {
        const id = choice.cardId;
        if (!id || !legalIds.has(id)) return "Carte invalide.";
        this.pending = null;
        if (d.type === "steal") this.applySteal(this.byId(playerId)!, id);
        else this.applyDiscard(id);
      }
      this.settle();
      return null;
    }

    // — décisions ciblant un JOUEUR —
    const targetId = choice.targetId;
    if (!targetId || !(d.legalTargetIds ?? []).includes(targetId)) return "Cible invalide.";
    this.applyPlayerDecision(d, targetId);
    this.settle();
    return null;
  }

  private ensureTurn(playerId: string): string | null {
    if (this.phase !== "playing") return "La partie n'est pas en cours.";
    if (this.pending) return "Une décision est en attente.";
    if (this.forcedStack.length) return "Pioche forcée en cours.";
    if (this.currentPlayerId !== playerId) return "Ce n'est pas votre tour.";
    const p = this.byId(playerId);
    if (!p || p.status !== "active") return "Vous n'êtes plus en jeu.";
    return null;
  }

  // ───────────────────────── Résolution d'une carte ─────────────────────────

  private resolveCard(player: InternalPlayer, card: Card): void {
    switch (card.kind) {
      case "number":
        this.resolveNumber(player, card);
        break;
      case "modifier":
        player.tableau.push(card);
        this.emitDraw(player.id, card, "ok");
        break;
      case "malus":
        this.resolveMalus(player, card);
        break;
      case "action":
        this.resolveAction(player, card);
        break;
    }
  }

  private resolveNumber(player: InternalPlayer, card: Card): void {
    // 7 Porte-malheur : défausse tes nombres + malus, ne garde que ce 7. Ne saute jamais.
    if (card.special === "unlucky") {
      this.purgeNumbersAndMalus(player);
      player.tableau.push(card);
      this.emitDraw(player.id, card, "purge");
      this.pushLog(`☠️ ${player.name} pioche le 7 Porte-malheur et défausse ses cartes !`);
      return;
    }

    if (this.isBustingDuplicate(player, card)) {
      if (player.hasSecondChance) {
        // La 2e chance annule le doublon : on défausse la 2e chance + la carte.
        player.hasSecondChance = false;
        const scIdx = player.tableau.findIndex((c) => c.action === "second_chance");
        if (scIdx >= 0) this.discard.push(...player.tableau.splice(scIdx, 1));
        this.discard.push(card);
        this.emitDraw(player.id, card, "saved");
        this.pushLog(`❤️ ${player.name} utilise sa 2e chance sur un doublon (${card.value}).`);
      } else {
        player.status = "busted";
        this.discard.push(card);
        this.emitDraw(player.id, card, "bust");
        this.pushLog(`💥 ${player.name} fait un doublon (${card.value}) et saute !`);
      }
      return;
    }

    player.tableau.push(card);
    if (this.numberCount(player) === FLIP7_COUNT) {
      player.status = "flip7";
      this.emitDraw(player.id, card, "flip7");
      this.pushLog(`🎉 ${player.name} réalise un FLIP 7 ! (+${FLIP7_BONUS} pts)`);
    } else {
      this.emitDraw(player.id, card, "ok");
    }
  }

  /** Détermine si poser cette carte nombre constitue un doublon faisant sauter. */
  private isBustingDuplicate(player: InternalPlayer, card: Card): boolean {
    const value = card.value!;
    const same = this.numberCards(player).filter((c) => c.value === value);
    if (value === 13) {
      // 13 Porte-bonheur autorise un 2e 13 ; un 3e fait sauter.
      if (same.length === 0) return false;
      if (same.length === 1) {
        const luckyPresent = same[0].special === "lucky" || card.special === "lucky";
        return !luckyPresent;
      }
      return true; // 3e treize
    }
    return same.length > 0;
  }

  private resolveMalus(player: InternalPlayer, card: Card): void {
    this.emitDraw(player.id, card, "action");
    // En mode Sans Pitié, on peut viser même les joueurs ayant sauté.
    const pool = this.sansPitie ? this.players : this.nonBusted();
    const targets = pool.map((p) => p.id);
    if (!targets.length) {
      this.discard.push(card);
      return;
    }
    this.pendingCard = card;
    this.pending = {
      type: "give_malus",
      byPlayerId: player.id,
      legalTargetIds: targets,
    };
    this.maybeAutoResolve();
  }

  private resolveAction(player: InternalPlayer, card: Card): void {
    switch (card.action!) {
      case "freeze": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        this.pending = {
          type: "freeze",
          byPlayerId: player.id,
          legalTargetIds: this.activePlayers().map((p) => p.id),
        };
        this.maybeAutoResolve();
        break;
      }
      case "flip_three": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        this.pending = {
          type: "flip_three",
          byPlayerId: player.id,
          legalTargetIds: this.activePlayers().map((p) => p.id),
        };
        this.maybeAutoResolve();
        break;
      }
      case "second_chance": {
        this.emitDraw(player.id, card, "ok");
        if (!player.hasSecondChance) {
          player.hasSecondChance = true;
          player.tableau.push(card);
        } else {
          const targets = this.activePlayers()
            .filter((p) => p.id !== player.id && !p.hasSecondChance)
            .map((p) => p.id);
          if (targets.length) {
            this.pendingCard = card;
            this.pending = { type: "give_second_chance", byPlayerId: player.id, legalTargetIds: targets };
            this.maybeAutoResolve();
          } else {
            this.discard.push(card);
            this.pushLog(`${player.name} défausse une 2e chance en trop.`);
          }
        }
        break;
      }
      case "last_one": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        this.startPlayerTargetAction("last_one", player, this.nonBusted().map((p) => p.id));
        break;
      }
      case "four_in_row": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        this.startPlayerTargetAction("four_in_row", player, this.nonBusted().map((p) => p.id));
        break;
      }
      case "steal": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        const legal = this.collectCards((p) => p.id !== player.id && p.status !== "busted");
        if (!legal.length) break; // aucune carte à voler → ignorée
        this.pending = { type: "steal", byPlayerId: player.id, legalCards: legal, picksNeeded: 1 };
        break;
      }
      case "discard": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        const legal = this.collectCards((p) => p.id !== player.id && p.status !== "busted");
        if (!legal.length) break;
        this.pending = { type: "discard", byPlayerId: player.id, legalCards: legal, picksNeeded: 1 };
        break;
      }
      case "swap": {
        this.discard.push(card);
        this.emitDraw(player.id, card, "action");
        const legal = this.collectCards((p) => p.status !== "busted");
        if (legal.length < 2) break;
        this.pending = { type: "swap", byPlayerId: player.id, legalCards: legal, picksNeeded: 2 };
        break;
      }
    }
  }

  /** Prépare un pending ciblant un joueur (last_one / four_in_row), ignoré si vide. */
  private startPlayerTargetAction(
    type: "last_one" | "four_in_row",
    player: InternalPlayer,
    targets: string[]
  ): void {
    if (!targets.length) return;
    this.pending = { type, byPlayerId: player.id, legalTargetIds: targets };
    this.maybeAutoResolve();
  }

  // ───────────────────────── Application des décisions ─────────────────────────

  /** Si une décision joueur n'a qu'une seule cible légale, on l'applique d'office. */
  private maybeAutoResolve(): void {
    const d = this.pending;
    if (!d || !d.legalTargetIds || d.legalCards) return;
    if (d.legalTargetIds.length === 1) this.applyPlayerDecision(d, d.legalTargetIds[0]);
  }

  private applyPlayerDecision(d: PendingDecision, targetId: string): void {
    this.pending = null;
    const by = this.byId(d.byPlayerId)!;
    const target = this.byId(targetId)!;
    switch (d.type) {
      case "freeze":
        target.status = "frozen";
        this.pushLog(`❄️ ${by.name} gèle ${target.name}.`);
        break;
      case "flip_three":
        this.forcedStack.push(this.mkForced(targetId, 3));
        this.pushLog(`🔄 ${by.name} force ${target.name} à piocher 3 cartes.`);
        break;
      case "last_one":
        this.forcedStack.push(this.mkForced(targetId, 1, { thenStay: true }));
        this.pushLog(`🔒 ${by.name} : "${target.name}, juste une dernière !"`);
        break;
      case "four_in_row":
        this.forcedStack.push(this.mkForced(targetId, 4, { fourInRow: true }));
        this.pushLog(`⚡ ${by.name} force ${target.name} à piocher 4 cartes à la suite !`);
        break;
      case "give_second_chance":
        target.hasSecondChance = true;
        if (this.pendingCard) target.tableau.push(this.pendingCard);
        this.pendingCard = null;
        this.pushLog(`❤️ ${by.name} offre une 2e chance à ${target.name}.`);
        break;
      case "give_malus":
        if (this.pendingCard) target.tableau.push(this.pendingCard);
        this.pushLog(`😈 ${by.name} colle ${this.malusLabel(this.pendingCard?.malus)} à ${target.name} !`);
        this.pendingCard = null;
        break;
    }
  }

  private applySteal(thief: InternalPlayer, cardId: string): void {
    const found = this.takeCard(cardId);
    if (!found) return;
    thief.tableau.push(found.card);
    this.syncSecondChance(thief);
    this.pushLog(`🗡️ ${thief.name} vole ${this.cardLabel(found.card)} à ${found.owner.name}.`);
    this.tryFlip7(thief, found.card);
  }

  /** Une carte récupérée (vol / échange) peut compléter un Flip 7. */
  private tryFlip7(player: InternalPlayer, viaCard: Card): void {
    if (player.status === "active" && viaCard.kind === "number" && this.numberCount(player) === FLIP7_COUNT) {
      player.status = "flip7";
      this.emitDraw(player.id, viaCard, "flip7");
      this.pushLog(`🎉 ${player.name} réalise un FLIP 7 ! (+${FLIP7_BONUS} pts)`);
    }
  }

  private applyDiscard(cardId: string): void {
    const found = this.takeCard(cardId);
    if (!found) return;
    this.discard.push(found.card);
    if (found.card.action === "second_chance") found.owner.hasSecondChance = false;
    this.pushLog(`🔥 ${found.owner.name} défausse ${this.cardLabel(found.card)}.`);
  }

  private applySwap(idA: string, idB: string): void {
    const a = this.locateCard(idA);
    const b = this.locateCard(idB);
    if (!a || !b) return;
    a.owner.tableau[a.index] = b.card;
    b.owner.tableau[b.index] = a.card;
    this.syncSecondChance(a.owner);
    this.syncSecondChance(b.owner);
    this.pushLog(`🔀 Échange : ${this.cardLabel(a.card)} (${a.owner.name}) ↔ ${this.cardLabel(b.card)} (${b.owner.name}).`);
    this.tryFlip7(a.owner, b.card);
    this.tryFlip7(b.owner, a.card);
  }

  // ───────────────────────── Boucle de résolution ─────────────────────────

  private settle(): void {
    if (this.pending) return;

    while (this.forcedStack.length && !this.pending) {
      this.processForcedFlip();
    }
    if (this.pending) return;

    if (this.checkRoundEnd()) return;
    this.advanceTurn();
  }

  /** Une seule étape de pioche forcée par appel (la boucle settle relance). */
  private processForcedFlip(): void {
    const top = this.forcedStack[this.forcedStack.length - 1];
    const player = this.byId(top.playerId);
    if (!player) {
      this.forcedStack.pop();
      return;
    }

    // 1) Il reste des cartes à piocher et le joueur peut encore en recevoir.
    // Règle Vengeance : un joueur ayant stoppé (ou gelé) PEUT être forcé à
    // piocher (et donc sauter), mais il ne revient pas en jeu pour autant.
    if (top.remaining > 0 && this.canBeForced(player.status)) {
      top.remaining--;
      const card = this.drawCard();
      if (!card) {
        this.forcedStack = [];
        return;
      }
      this.pushLog(`(forcé) ${player.name} pioche ${this.cardLabel(card)}.`);
      if (top.fourInRow && (card.kind === "action" || card.kind === "malus")) {
        // compte parmi les 4, mais l'effet est appliqué APRÈS (si pas sauté).
        top.deferred.push(card);
        this.emitDraw(player.id, card, "action");
        this.pushLog(`(différé) l'effet de ${this.cardLabel(card)} s'appliquera après.`);
      } else {
        this.resolveCard(player, card);
      }
      return;
    }

    // 2) Plus de tirages : appliquer les effets différés un par un (si pas sauté).
    if (player.status !== "busted" && top.deferred.length) {
      const card = top.deferred.shift()!;
      this.pushLog(`(différé) ${player.name} subit ${this.cardLabel(card)}.`);
      this.resolveCard(player, card);
      return;
    }

    // 3) Terminé : Juste une dernière passe le joueur.
    if (top.thenStay && player.status === "active") {
      player.status = "stayed";
      this.pushLog(`${player.name} est passé (juste une dernière).`);
    }
    this.forcedStack.pop();
  }

  private checkRoundEnd(): boolean {
    const someoneFlip7 = this.players.some((p) => p.status === "flip7");
    const noneActive = !this.players.some((p) => p.status === "active");
    if (someoneFlip7 || noneActive) {
      this.endRound();
      return true;
    }
    return false;
  }

  private advanceTurn(): void {
    const order = this.players.map((p) => p.id);
    const startIdx = this.currentPlayerId ? order.indexOf(this.currentPlayerId) : -1;
    for (let step = 1; step <= order.length; step++) {
      const candidate = this.byId(order[(startIdx + step) % order.length])!;
      if (candidate.status === "active") {
        this.currentPlayerId = candidate.id;
        return;
      }
    }
    this.endRound();
  }

  // ───────────────────────── Fin de manche / partie ─────────────────────────

  private endRound(): void {
    for (const p of this.players) {
      const score = this.roundScore(p);
      p.totalScore += score;
      if (p.status !== "busted") this.pushLog(`${p.name} marque ${score} pts (total ${p.totalScore}).`);
      // On NE recycle pas ici : les cartes restent affichées (y compris celles
      // des joueurs qui ont sauté) jusqu'au début de la manche suivante.
    }

    const winner = this.players
      .filter((p) => p.totalScore >= this.targetScore)
      .sort((a, b) => b.totalScore - a.totalScore)[0];

    if (winner) {
      this.winnerId = winner.id;
      this.phase = "game_over";
      this.currentPlayerId = null;
      this.pushLog(`🏆 ${winner.name} remporte la partie avec ${winner.totalScore} pts !`);
    } else {
      this.phase = "round_over";
      this.currentPlayerId = null;
      this.pushLog(`Fin de la manche. L'hôte peut lancer la suivante.`);
    }
  }

  private roundScore(p: InternalPlayer): number {
    if (p.status === "busted") return 0;
    const numbers = this.numberCards(p);
    const sum = numbers.reduce((a, c) => a + (c.value ?? 0), 0);
    // Le Zéro : 0 pt à cette manche, sauf Flip 7.
    let base = this.holdsZero(p) && p.status !== "flip7" ? 0 : sum;

    const mods = p.tableau.filter((c) => c.kind === "modifier").map((c) => c.modifier!);
    if (mods.includes("x2")) base *= 2;
    if (p.tableau.some((c) => c.malus === "div2")) base = Math.floor(base / 2);

    const flatBonus = mods.filter((m) => m !== "x2").reduce((a, m) => a + parseInt(m, 10), 0);
    const flatMalus = p.tableau
      .filter((c) => c.kind === "malus" && c.malus !== "div2")
      .reduce((a, c) => a + Math.abs(parseInt(c.malus!, 10)), 0);

    let total = base + flatBonus - flatMalus;
    if (!this.sansPitie) total = Math.max(0, total);
    if (p.status === "flip7") total += FLIP7_BONUS;
    return total;
  }

  private recycleTableau(p: InternalPlayer): void {
    if (p.tableau.length) {
      this.discard.push(...p.tableau);
      p.tableau = [];
    }
  }

  // ───────────────────────── Utilitaires ─────────────────────────

  private mkForced(
    playerId: string,
    remaining: number,
    opts: { thenStay?: boolean; fourInRow?: boolean } = {}
  ): ForcedFlip {
    return {
      playerId,
      remaining,
      thenStay: !!opts.thenStay,
      fourInRow: !!opts.fourInRow,
      deferred: [],
    };
  }

  private purgeNumbersAndMalus(player: InternalPlayer): void {
    const kept: Card[] = [];
    for (const c of player.tableau) {
      if (c.kind === "number" || c.kind === "malus") this.discard.push(c);
      else kept.push(c);
    }
    player.tableau = kept;
  }

  private numberCards(p: InternalPlayer): Card[] {
    return p.tableau.filter((c) => c.kind === "number");
  }
  private numberCount(p: InternalPlayer): number {
    return this.numberCards(p).length;
  }
  private holdsZero(p: InternalPlayer): boolean {
    return this.numberCards(p).some((c) => c.special === "zero");
  }

  /** Toutes les cartes ciblables (face visible) selon un filtre de propriétaire. */
  private collectCards(
    filter: (p: InternalPlayer) => boolean
  ): { cardId: string; ownerId: string; card: PublicCard }[] {
    const out: { cardId: string; ownerId: string; card: PublicCard }[] = [];
    for (const p of this.players) {
      if (!filter(p)) continue;
      for (const c of p.tableau) out.push({ cardId: c.id, ownerId: p.id, card: this.toPublic(c) });
    }
    return out;
  }

  private locateCard(cardId: string): { owner: InternalPlayer; index: number; card: Card } | null {
    for (const owner of this.players) {
      const index = owner.tableau.findIndex((c) => c.id === cardId);
      if (index >= 0) return { owner, index, card: owner.tableau[index] };
    }
    return null;
  }

  private takeCard(cardId: string): { owner: InternalPlayer; card: Card } | null {
    const loc = this.locateCard(cardId);
    if (!loc) return null;
    loc.owner.tableau.splice(loc.index, 1);
    this.syncSecondChance(loc.owner);
    return { owner: loc.owner, card: loc.card };
  }

  private syncSecondChance(p: InternalPlayer): void {
    p.hasSecondChance = p.tableau.some((c) => c.action === "second_chance");
  }

  private drawCard(): Card | null {
    if (this.deck.length === 0) {
      if (this.discard.length === 0) return null;
      this.deck = shuffle(this.discard);
      this.discard = [];
      this.pushLog("(la défausse est remélangée)");
    }
    return this.deck.pop() ?? null;
  }

  private activePlayers(): InternalPlayer[] {
    return this.players.filter((p) => p.status === "active");
  }
  private nonBusted(): InternalPlayer[] {
    return this.players.filter((p) => p.status !== "busted");
  }
  /** Un joueur peut être forcé à piocher tant qu'il n'a ni sauté ni fait Flip 7. */
  private canBeForced(status: string): boolean {
    return status === "active" || status === "stayed" || status === "frozen";
  }

  private byId(id: string | null): InternalPlayer | undefined {
    return this.players.find((p) => p.id === id);
  }
  private currentName(): string {
    return this.byId(this.currentPlayerId)?.name ?? "?";
  }

  private malusLabel(m?: MalusType): string {
    if (!m) return "un malus";
    return m === "div2" ? "÷2" : m;
  }

  private cardLabel(card: Card): string {
    if (card.kind === "number") {
      const tag =
        card.special === "unlucky"
          ? " Porte-malheur"
          : card.special === "lucky"
          ? " Porte-bonheur"
          : "";
      return `[${card.value}${tag}]`;
    }
    if (card.kind === "modifier") return `(${card.modifier})`;
    if (card.kind === "malus") return `{${this.malusLabel(card.malus)}}`;
    const names: Record<string, string> = {
      freeze: "Freeze ❄️",
      flip_three: "Flip Three 🔄",
      second_chance: "Second Chance ❤️",
      last_one: "Juste une dernière 🔒",
      four_in_row: "Quatre à la suite ⚡",
      swap: "Échange 🔀",
      steal: "Vol 🗡️",
      discard: "Défausse 🔥",
    };
    return names[card.action!] ?? "?";
  }

  private pushLog(line: string): void {
    this.log.push(line);
    if (this.log.length > 14) this.log.shift();
  }

  private emitDraw(playerId: string, card: Card, result: DrawResult): void {
    this.events.push({
      type: "draw",
      playerId,
      result,
      card: {
        id: card.id,
        kind: card.kind,
        value: card.value,
        special: card.special,
        modifier: card.modifier,
        malus: card.malus,
        action: card.action,
      },
    });
  }

  drainEvents(): AnimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ───────────────────────── Vue publique ─────────────────────────

  private toPublic(c: Card): PublicCard {
    return {
      id: c.id,
      kind: c.kind,
      value: c.value,
      special: c.special,
      modifier: c.modifier,
      malus: c.malus,
      action: c.action,
    };
  }

  getPublicState(): PublicGameState {
    return {
      kind: "flip7",
      roomCode: this.roomCode,
      phase: this.phase,
      mode: this.mode,
      sansPitie: this.sansPitie,
      hostId: this.hostId,
      targetScore: this.targetScore,
      round: this.roundNumber,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        totalScore: p.totalScore,
        cards: p.tableau.map((c) => this.toPublic(c)),
        hasSecondChance: p.hasSecondChance,
        status: p.status,
      })),
      currentPlayerId: this.currentPlayerId,
      deckCount: this.deck.length,
      discardCount: this.discard.length,
      pending: this.pending ? { ...this.pending } : null,
      log: [...this.log],
      winnerId: this.winnerId,
    };
  }
}
