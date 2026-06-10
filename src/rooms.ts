// Gestion des salons (rooms) : un code à 4 lettres -> une partie (Flip 7 ou 6 qui prend).
import { Flip7Game } from "./game/engine.js";
import { SixNimmtGame } from "./game/sixnimmt.js";
import { GameMode } from "./game/types.js";

export type GameType = "flip7" | "sixnimmt";
export type AnyGame = Flip7Game | SixNimmtGame;

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sans I,O,0,1 ambigus

export class RoomManager {
  private rooms = new Map<string, AnyGame>();

  private genCode(): string {
    let code: string;
    do {
      code = Array.from(
        { length: 4 },
        () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]
      ).join("");
    } while (this.rooms.has(code));
    return code;
  }

  create(
    hostId: string,
    opts: {
      gameType?: GameType;
      mode?: GameMode;
      sansPitie?: boolean;
      targetScore?: number;
      endScore?: number;
    } = {}
  ): AnyGame {
    const code = this.genCode();
    const game: AnyGame =
      opts.gameType === "sixnimmt"
        ? new SixNimmtGame(code, hostId, { endScore: opts.endScore })
        : new Flip7Game(code, hostId, { mode: opts.mode, sansPitie: opts.sansPitie, targetScore: opts.targetScore });
    this.rooms.set(code, game);
    return game;
  }

  get(code: string): AnyGame | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  delete(code: string): void {
    this.rooms.delete(code.toUpperCase());
  }

  /** Supprime les salons vides (tous déconnectés) pour libérer la mémoire. */
  cleanup(): void {
    for (const [code, game] of this.rooms) {
      if (game.playerCount === 0) this.rooms.delete(code);
    }
  }
}
