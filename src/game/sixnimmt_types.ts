// Types partagés pour « 6 qui prend ! » (6 nimmt!).
// Le serveur est l'unique arbitre ; le client affiche l'état qu'il reçoit.

export type SixPhase = "lobby" | "selecting" | "resolving" | "round_over" | "game_over";

/** Carte exposée : sa valeur et son nombre de têtes de bœuf. */
export interface SixCard {
  value: number;
  heads: number;
}

export interface SixPlayerState {
  id: string;
  name: string;
  connected: boolean;
  /** total de têtes de bœuf accumulées (pénalité ; le plus petit gagne) */
  totalHeads: number;
  /** nombre de cartes en main (la main elle-même est privée) */
  handCount: number;
  /** a déjà choisi sa carte pour ce pli (sans révéler laquelle) */
  hasSelected: boolean;
}

/** Décision en attente : un joueur doit ramasser une rangée (carte trop basse). */
export interface SixRowChoice {
  playerId: string;
  card: number;
}

/** Événements d'animation diffusés au moment de la résolution d'un pli. */
export type SixEvent =
  | { type: "deal"; round: number }
  | { type: "reveal"; plays: { playerId: string; card: number }[] }
  | { type: "place"; playerId: string; card: number; row: number }
  | { type: "take"; playerId: string; row: number; cards: number[]; heads: number; card: number };

export interface SixPublicState {
  kind: "sixnimmt";
  roomCode: string;
  phase: SixPhase;
  hostId: string;
  endScore: number;
  round: number;
  rows: SixCard[][];
  players: SixPlayerState[];
  pendingRowChoice: SixRowChoice | null;
  winnerId: string | null;
  log: string[];
  /** vue privée du joueur destinataire (null pour la vue « publique » d'animation) */
  you: { hand: SixCard[]; selected: number | null; mustChooseRow: boolean } | null;
}
