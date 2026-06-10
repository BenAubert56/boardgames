// Moteur « 6 qui prend ! » (6 nimmt!) — arbitre unique côté serveur.
// Sélection simultanée d'une carte, 4 rangées partagées, têtes de bœuf en
// pénalité, le plus PETIT score gagne. Fin quand un joueur atteint le seuil.
import { shuffle } from "./deck.js";
import {
  SixCard,
  SixEvent,
  SixPhase,
  SixPublicState,
  SixRowChoice,
} from "./sixnimmt_types.js";

const HAND_SIZE = 10;
const ROWS = 4;
const ROW_MAX = 5; // la 6e carte fait ramasser la rangée
const DEFAULT_END = 66;
const DECK_SIZE = 104;

interface SixPlayer {
  id: string;
  name: string;
  connected: boolean;
  totalHeads: number;
  hand: number[];
  selected: number | null;
}

/** Têtes de bœuf d'une carte (règles standard de 6 qui prend). */
export function headsOf(value: number): number {
  if (value === 55) return 7;
  if (value % 11 === 0) return 5;
  if (value % 10 === 0) return 3;
  if (value % 5 === 0) return 2;
  return 1;
}

export class SixNimmtGame {
  readonly kind = "sixnimmt" as const;
  readonly roomCode: string;
  readonly endScore: number;
  hostId: string;
  phase: SixPhase = "lobby";

  private players: SixPlayer[] = [];
  private rows: number[][] = [];
  private deck: number[] = [];
  private round = 0;
  private pendingRowChoice: SixRowChoice | null = null;
  private resolveQueue: { playerId: string; card: number }[] = [];
  private winnerId: string | null = null;
  private log: string[] = [];
  private events: SixEvent[] = [];

  constructor(roomCode: string, hostId: string, opts: { endScore?: number } = {}) {
    this.roomCode = roomCode;
    this.hostId = hostId;
    this.endScore = opts.endScore ?? DEFAULT_END;
  }

  // ───────────────────────── Joueurs ─────────────────────────

  addPlayer(id: string, name: string): boolean {
    const existing = this.players.find((p) => p.id === id);
    if (existing) {
      existing.connected = true;
      return true;
    }
    if (this.phase !== "lobby") return false;
    if (this.players.length >= 10) return false;
    this.players.push({ id, name, connected: true, totalHeads: 0, hand: [], selected: null });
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
      // Si une décision de ramassage l'attendait, on auto-résout pour ne pas bloquer.
      if (this.pendingRowChoice && this.pendingRowChoice.playerId === id) {
        this.autoChooseRow();
      } else if (this.phase === "selecting") {
        this.maybeResolve();
      }
    }
  }

  get playerCount(): number {
    return this.players.length;
  }

  playerIds(): string[] {
    return this.players.map((p) => p.id);
  }

  // ───────────────────────── Cycle ─────────────────────────

  startGame(byPlayerId: string): string | null {
    if (byPlayerId !== this.hostId) return "Seul l'hôte peut lancer la partie.";
    if (this.phase !== "lobby") return "La partie est déjà en cours.";
    if (this.players.length < 2) return "Il faut au moins 2 joueurs.";
    this.startDeal();
    return null;
  }

  private startDeal(): void {
    this.deck = shuffle(Array.from({ length: DECK_SIZE }, (_, i) => i + 1));
    for (const p of this.players) {
      p.hand = this.deck.splice(0, HAND_SIZE).sort((a, b) => a - b);
      p.selected = null;
    }
    this.rows = Array.from({ length: ROWS }, () => [this.deck.pop()!]);
    this.pendingRowChoice = null;
    this.resolveQueue = [];
    this.round++;
    this.phase = "selecting";
    this.events.push({ type: "deal", round: this.round });
    this.pushLog(`— Donne ${this.round} — choisissez votre carte.`);
  }

  nextRound(byPlayerId: string): string | null {
    if (byPlayerId !== this.hostId) return "Seul l'hôte peut lancer la donne.";
    if (this.phase !== "round_over") return "Aucune donne à enchaîner.";
    this.startDeal();
    return null;
  }

  replay(byPlayerId: string): string | null {
    if (byPlayerId !== this.hostId) return "Seul l'hôte peut relancer la partie.";
    if (this.phase !== "game_over") return "La partie n'est pas terminée.";
    for (const p of this.players) {
      p.totalHeads = 0;
      p.hand = [];
      p.selected = null;
    }
    this.rows = [];
    this.deck = [];
    this.round = 0;
    this.pendingRowChoice = null;
    this.resolveQueue = [];
    this.winnerId = null;
    this.phase = "lobby";
    this.log = [];
    this.pushLog("🔄 Nouvelle partie ! En attente du lancement par l'hôte.");
    return null;
  }

  // ───────────────────────── Actions ─────────────────────────

  select(playerId: string, value: number): string | null {
    if (this.phase !== "selecting") return "Ce n'est pas le moment de choisir.";
    const p = this.players.find((p) => p.id === playerId);
    if (!p) return "Joueur introuvable.";
    if (!p.hand.includes(value)) return "Tu n'as pas cette carte.";
    // Tant que tout le monde n'a pas joué, on peut changer d'avis (ou annuler).
    if (p.selected === value) {
      p.selected = null; // déselection
      return null;
    }
    p.selected = value;
    this.maybeResolve();
    return null;
  }

  chooseRow(playerId: string, rowIndex: number): string | null {
    if (!this.pendingRowChoice) return "Aucune rangée à ramasser.";
    if (this.pendingRowChoice.playerId !== playerId) return "Ce n'est pas à toi de choisir.";
    if (rowIndex < 0 || rowIndex >= this.rows.length) return "Rangée invalide.";
    this.takeRow(playerId, rowIndex, this.pendingRowChoice.card);
    this.pendingRowChoice = null;
    this.resolveQueue.shift(); // la carte en attente vient d'être placée
    this.continueResolution();
    return null;
  }

  // ───────────────────────── Résolution d'un pli ─────────────────────────

  /** Si tout le monde a choisi (auto pour les déconnectés), on résout le pli. */
  private maybeResolve(): void {
    if (this.phase !== "selecting") return;
    for (const p of this.players) {
      if (p.selected === null) {
        if (!p.connected && p.hand.length) p.selected = Math.min(...p.hand); // auto
        else if (p.hand.length) return; // on attend ce joueur
      }
    }
    this.resolveTrick();
  }

  private resolveTrick(): void {
    const plays = this.players
      .filter((p) => p.selected !== null)
      .map((p) => ({ playerId: p.id, card: p.selected as number }));
    // on retire la carte jouée de chaque main
    for (const p of this.players) {
      if (p.selected !== null) {
        p.hand = p.hand.filter((c) => c !== p.selected);
      }
    }
    plays.sort((a, b) => a.card - b.card); // placement par ordre croissant
    this.resolveQueue = plays;
    this.phase = "resolving";
    this.events.push({ type: "reveal", plays: plays.map((p) => ({ ...p })) });
    this.pushLog(`Cartes révélées : ${plays.map((p) => p.card).join(", ")}.`);
    this.continueResolution();
  }

  private continueResolution(): void {
    while (this.resolveQueue.length) {
      const play = this.resolveQueue[0];
      const target = this.targetRow(play.card);

      if (target === -1) {
        // carte plus petite que toutes les rangées : le joueur choisit laquelle ramasser
        this.pendingRowChoice = { playerId: play.playerId, card: play.card };
        this.pushLog(`${this.nameOf(play.playerId)} doit ramasser une rangée (carte ${play.card}).`);
        return; // on attend chooseRow
      }

      if (this.rows[target].length >= ROW_MAX) {
        this.takeRow(play.playerId, target, play.card); // 6e carte → ramasse
      } else {
        this.rows[target].push(play.card);
        this.events.push({ type: "place", playerId: play.playerId, card: play.card, row: target });
      }
      this.resolveQueue.shift();
    }
    this.finishTrick();
  }

  /** Rangée d'accueil : celle dont la dernière carte est la plus grande tout en
   *  restant inférieure à la carte jouée. -1 si la carte est plus petite que toutes. */
  private targetRow(card: number): number {
    let best = -1;
    let bestLast = -1;
    for (let i = 0; i < this.rows.length; i++) {
      const last = this.rows[i][this.rows[i].length - 1];
      if (last < card && last > bestLast) {
        bestLast = last;
        best = i;
      }
    }
    return best;
  }

  private takeRow(playerId: string, rowIndex: number, newCard: number): void {
    const taken = this.rows[rowIndex];
    const heads = taken.reduce((a, v) => a + headsOf(v), 0);
    const player = this.players.find((p) => p.id === playerId)!;
    player.totalHeads += heads;
    this.events.push({ type: "take", playerId, row: rowIndex, cards: [...taken], heads, card: newCard });
    this.pushLog(`🐮 ${player.name} ramasse la rangée ${rowIndex + 1} (+${heads} têtes, total ${player.totalHeads}).`);
    this.rows[rowIndex] = [newCard];
  }

  private autoChooseRow(): void {
    if (!this.pendingRowChoice) return;
    // rangée la moins coûteuse
    let best = 0;
    let bestHeads = Infinity;
    for (let i = 0; i < this.rows.length; i++) {
      const h = this.rows[i].reduce((a, v) => a + headsOf(v), 0);
      if (h < bestHeads) {
        bestHeads = h;
        best = i;
      }
    }
    this.takeRow(this.pendingRowChoice.playerId, best, this.pendingRowChoice.card);
    this.pendingRowChoice = null;
    this.resolveQueue.shift();
    this.continueResolution();
  }

  private finishTrick(): void {
    for (const p of this.players) p.selected = null;
    if (this.players.every((p) => p.hand.length === 0)) {
      this.endDeal();
    } else {
      this.phase = "selecting";
    }
  }

  private endDeal(): void {
    const maxHeads = Math.max(...this.players.map((p) => p.totalHeads));
    if (maxHeads >= this.endScore) {
      const winner = [...this.players].sort((a, b) => a.totalHeads - b.totalHeads)[0];
      this.winnerId = winner.id;
      this.phase = "game_over";
      this.pushLog(`🏆 ${winner.name} gagne avec seulement ${winner.totalHeads} têtes !`);
    } else {
      this.phase = "round_over";
      this.pushLog("Fin de la donne. L'hôte peut lancer la suivante.");
    }
  }

  // ───────────────────────── Utilitaires ─────────────────────────

  private nameOf(id: string): string {
    return this.players.find((p) => p.id === id)?.name ?? "?";
  }

  private pushLog(line: string): void {
    this.log.push(line);
    if (this.log.length > 14) this.log.shift();
  }

  drainEvents(): SixEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  // ───────────────────────── Vue publique (par joueur) ─────────────────────────

  private toCards(values: number[]): SixCard[] {
    return values.map((value) => ({ value, heads: headsOf(value) }));
  }

  getPublicState(viewerId: string | null): SixPublicState {
    const viewer = viewerId ? this.players.find((p) => p.id === viewerId) : undefined;
    return {
      kind: "sixnimmt",
      roomCode: this.roomCode,
      phase: this.phase,
      hostId: this.hostId,
      endScore: this.endScore,
      round: this.round,
      rows: this.rows.map((r) => this.toCards(r)),
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: p.connected,
        totalHeads: p.totalHeads,
        handCount: p.hand.length,
        hasSelected: p.selected !== null,
      })),
      pendingRowChoice: this.pendingRowChoice ? { ...this.pendingRowChoice } : null,
      winnerId: this.winnerId,
      log: [...this.log],
      you: viewer
        ? {
            hand: this.toCards([...viewer.hand].sort((a, b) => a - b)),
            selected: viewer.selected,
            mustChooseRow: this.pendingRowChoice?.playerId === viewer.id,
          }
        : null,
    };
  }
}
