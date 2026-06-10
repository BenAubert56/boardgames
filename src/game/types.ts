// Types partagés décrivant l'état du jeu Flip 7.
// Le serveur est l'unique source de vérité : ces structures sont envoyées
// (filtrées) aux clients qui se contentent de les afficher.

/** Modes de jeu : le paquet original, l'extension Vengeance, ou les deux mélangés. */
export type GameMode = "normal" | "vengeance" | "mix";

export type CardKind = "number" | "modifier" | "malus" | "action";

/** Cartes nombre spéciales (mode Vengeance). */
export type NumberSpecial =
  | "zero" // Le Zéro : 0 pt sauf Flip 7, interdit de stopper
  | "unlucky" // 7 Porte-malheur : défausse tes autres cartes
  | "lucky"; // 13 Porte-bonheur : autorise un 2e 13

export type ActionType =
  // — original —
  | "freeze"
  | "flip_three"
  | "second_chance"
  // — Vengeance —
  | "last_one" // Juste une dernière : la cible pioche 1 carte puis est passée
  | "four_in_row" // Quatre à la suite : la cible pioche 4 cartes
  | "swap" // Échange : échange deux cartes face visible
  | "steal" // Vol : prends une carte d'un joueur
  | "discard"; // Défausse : force un joueur à défausser une carte

/** Modificateurs bonus du jeu original. */
export type ModifierType = "+2" | "+4" | "+6" | "+8" | "+10" | "x2";

/** Cartes Malus (Vengeance) : valeurs négatives + division par deux. */
export type MalusType = "-2" | "-4" | "-6" | "-8" | "-10" | "div2";

export interface Card {
  /** identifiant unique (utile pour les animations et le ciblage côté client) */
  id: string;
  kind: CardKind;
  /** valeur 0..13 pour les cartes nombre */
  value?: number;
  special?: NumberSpecial;
  modifier?: ModifierType;
  malus?: MalusType;
  action?: ActionType;
}

/** Carte exposée au client (posée devant un joueur). */
export interface PublicCard {
  id: string;
  kind: CardKind;
  value?: number;
  special?: NumberSpecial;
  modifier?: ModifierType;
  malus?: MalusType;
  action?: ActionType; // uniquement la Second Chance qui reste posée
}

export type PlayerRoundStatus =
  | "active" // en jeu, peut Hit/Stay
  | "stayed" // s'est arrêté volontairement (ou passé par Juste une dernière)
  | "frozen" // gelé par une carte Freeze (points sécurisés)
  | "busted" // doublon = manche perdue
  | "flip7"; // a réuni 7 nombres uniques (bonus +15)

export interface PlayerState {
  id: string;
  name: string;
  connected: boolean;
  /** score total cumulé sur toute la partie */
  totalScore: number;
  // --- état de la manche en cours ---
  /** toutes les cartes posées devant le joueur (ordre de pose) */
  cards: PublicCard[];
  hasSecondChance: boolean; // possède une carte Second Chance (dérivé, pratique)
  status: PlayerRoundStatus;
}

/** Type d'une décision attendue d'un joueur (ciblage). */
export type PendingType =
  | "freeze"
  | "flip_three"
  | "give_second_chance"
  | "last_one"
  | "four_in_row"
  | "give_malus"
  | "steal"
  | "discard"
  | "swap";

/** Une décision attendue d'un joueur (ciblage d'une carte action / malus). */
export interface PendingDecision {
  type: PendingType;
  byPlayerId: string; // joueur qui doit choisir la cible
  /** cibles joueur légales (freeze, flip_three, last_one, four_in_row, give_*) */
  legalTargetIds?: string[];
  /** cartes ciblables (steal, discard, swap), avec leur propriétaire */
  legalCards?: { cardId: string; ownerId: string; card: PublicCard }[];
  /** nombre de cartes à sélectionner (swap = 2, sinon 1) */
  picksNeeded?: number;
  /** données mémorisées le temps de la décision (carte malus à donner, etc.) */
  payload?: { malus?: MalusType };
}

export type GamePhase = "lobby" | "playing" | "round_over" | "game_over";

/**
 * Événement d'animation diffusé à TOUS les clients au moment d'une action,
 * pour qu'ils jouent la même animation (carte volante, doublon, etc.).
 */
export type DrawResult = "ok" | "bust" | "saved" | "flip7" | "action" | "purge";

export type AnimEvent =
  | {
      type: "draw";
      playerId: string;
      result: DrawResult;
      card: {
        id: string;
        kind: CardKind;
        value?: number;
        special?: NumberSpecial;
        modifier?: ModifierType;
        malus?: MalusType;
        action?: ActionType;
      };
    }
  | { type: "new_round"; round: number };

export interface PublicGameState {
  kind: "flip7";
  roomCode: string;
  phase: GamePhase;
  mode: GameMode;
  sansPitie: boolean;
  hostId: string;
  targetScore: number;
  round: number;
  players: PlayerState[];
  currentPlayerId: string | null;
  deckCount: number;
  discardCount: number;
  pending: PendingDecision | null;
  /** journal lisible des derniers événements */
  log: string[];
  winnerId: string | null;
}
