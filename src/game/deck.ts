// Construction et mélange du paquet Flip 7, selon le mode de jeu.
import { Card, GameMode, MalusType, ModifierType } from "./types.js";

let idCounter = 0;
const nextId = () => `c${idCounter++}`;

/**
 * Paquet du jeu ORIGINAL :
 *  - Nombres 0..12, en quantité égale à leur valeur (0 : une seule carte).
 *  - Modificateurs bonus : +2,+4,+6,+8,+10 et x2 (un de chaque).
 *  - Actions : Freeze ×3, Flip Three ×3, Second Chance ×3.
 */
function buildNormalCards(): Card[] {
  const cards: Card[] = [];

  for (let value = 0; value <= 12; value++) {
    const count = value === 0 ? 1 : value;
    for (let i = 0; i < count; i++) cards.push({ id: nextId(), kind: "number", value });
  }

  const modifiers: ModifierType[] = ["+2", "+4", "+6", "+8", "+10", "x2"];
  for (const modifier of modifiers) cards.push({ id: nextId(), kind: "modifier", modifier });

  for (let i = 0; i < 3; i++) {
    cards.push({ id: nextId(), kind: "action", action: "freeze" });
    cards.push({ id: nextId(), kind: "action", action: "flip_three" });
    cards.push({ id: nextId(), kind: "action", action: "second_chance" });
  }

  return cards;
}

/**
 * Paquet VENGEANCE :
 *  - Nombres 0..13 (quantité = valeur, 0 : une carte) = 92 cartes, dont trois
 *    spéciales : le 0, UN des 7 (Porte-malheur), UN des 13 (Porte-bonheur).
 *  - 6 Malus : -2,-4,-6,-8,-10 et ÷2.
 *  - 10 Actions : Juste une dernière, Quatre à la suite, Échange, Vol, Défausse (×2 chacune).
 */
function buildVengeanceCards(): Card[] {
  const cards: Card[] = [];

  for (let value = 0; value <= 13; value++) {
    const count = value === 0 ? 1 : value;
    for (let i = 0; i < count; i++) {
      const card: Card = { id: nextId(), kind: "number", value };
      // La première carte 0 / 7 / 13 du lot est la spéciale.
      if (value === 0) card.special = "zero";
      else if (value === 7 && i === 0) card.special = "unlucky";
      else if (value === 13 && i === 0) card.special = "lucky";
      cards.push(card);
    }
  }

  const malus: MalusType[] = ["-2", "-4", "-6", "-8", "-10", "div2"];
  for (const m of malus) cards.push({ id: nextId(), kind: "malus", malus: m });

  for (let i = 0; i < 2; i++) {
    cards.push({ id: nextId(), kind: "action", action: "last_one" });
    cards.push({ id: nextId(), kind: "action", action: "four_in_row" });
    cards.push({ id: nextId(), kind: "action", action: "swap" });
    cards.push({ id: nextId(), kind: "action", action: "steal" });
    cards.push({ id: nextId(), kind: "action", action: "discard" });
  }

  return cards;
}

/** Compose le paquet selon le mode choisi. */
export function buildDeck(mode: GameMode): Card[] {
  if (mode === "normal") return buildNormalCards();
  if (mode === "vengeance") return buildVengeanceCards();
  return [...buildNormalCards(), ...buildVengeanceCards()]; // mix
}

/** Mélange de Fisher-Yates (en place), renvoie le tableau pour le chaînage. */
export function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
