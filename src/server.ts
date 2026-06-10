// Serveur Flip 7 : sert le front statique + pilote le temps réel via Socket.IO.
import express from "express";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Server } from "socket.io";
import { RoomManager, AnyGame, GameType } from "./rooms.js";
import { GameMode } from "./game/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: "*" } });
const rooms = new RoomManager();

// Front statique (dossier public/ copié à la racine de l'image).
app.use(express.static(join(__dirname, "..", "public")));
app.get("/health", (_req, res) => res.json({ ok: true }));

// On garde le lien socket.id -> { code, name } pour gérer les déconnexions.
interface Session {
  code: string;
  name: string;
}
const sessions = new Map<string, Session>();

function broadcast(code: string): void {
  const game = rooms.get(code);
  if (!game) return;
  if (game.kind === "flip7") {
    // Flip 7 : tout est public, un seul état pour le salon.
    const state = game.getPublicState();
    const events = game.drainEvents();
    if (events.length) io.to(code).emit("anim", { events, state });
    else io.to(code).emit("state", state);
  } else {
    // 6 qui prend : les mains sont privées → un état par joueur. On joint les
    // events à chaque envoi pour que le client anime l'ancien → nouveau plateau.
    const events = game.drainEvents();
    for (const pid of game.playerIds()) {
      io.to(pid).emit("six", { state: game.getPublicState(pid), events });
    }
  }
}

io.on("connection", (socket) => {
  // --- Créer une partie ---
  socket.on(
    "create",
    (
      {
        name,
        gameType,
        mode,
        sansPitie,
      }: { name: string; gameType?: GameType; mode?: GameMode; sansPitie?: boolean },
      ack
    ) => {
    const clean = (name || "Joueur").trim().slice(0, 16);
    const safeType: GameType = gameType === "sixnimmt" ? "sixnimmt" : "flip7";
    const safeMode: GameMode = mode === "vengeance" || mode === "mix" ? mode : "normal";
    const game = rooms.create(socket.id, { gameType: safeType, mode: safeMode, sansPitie: !!sansPitie });
    game.addPlayer(socket.id, clean);
    socket.join(game.roomCode);
    sessions.set(socket.id, { code: game.roomCode, name: clean });
    ack?.({ ok: true, code: game.roomCode });
    broadcast(game.roomCode);
    }
  );

  // --- Rejoindre une partie ---
  socket.on(
    "join",
    ({ code, name }: { code: string; name: string }, ack) => {
      const game = rooms.get(code);
      if (!game) return ack?.({ ok: false, error: "Salon introuvable." });
      const clean = (name || "Joueur").trim().slice(0, 16);
      if (!game.addPlayer(socket.id, clean))
        return ack?.({ ok: false, error: "Impossible de rejoindre (partie pleine ou déjà lancée)." });
      socket.join(game.roomCode);
      sessions.set(socket.id, { code: game.roomCode, name: clean });
      ack?.({ ok: true, code: game.roomCode });
      broadcast(game.roomCode);
    }
  );

  // --- Actions de jeu ---
  type Ack = (r: { ok: boolean; error?: string }) => void;
  // Exécute une action sur la partie du joueur puis diffuse l'état.
  const act = (ack: Ack | undefined, fn: (game: AnyGame) => string | null): void => {
    const sess = sessions.get(socket.id);
    const game = sess ? rooms.get(sess.code) : undefined;
    if (!game || !sess) return ack?.({ ok: false, error: "Pas de partie." });
    const err = fn(game);
    if (err) return ack?.({ ok: false, error: err });
    ack?.({ ok: true });
    broadcast(sess.code);
  };

  // Communes aux deux jeux.
  socket.on("start", (ack?: Ack) => act(ack, (g) => g.startGame(socket.id)));
  socket.on("nextRound", (ack?: Ack) => act(ack, (g) => g.nextRound(socket.id)));
  socket.on("replay", (ack?: Ack) => act(ack, (g) => g.replay(socket.id)));

  // Spécifiques Flip 7.
  socket.on("hit", (ack?: Ack) =>
    act(ack, (g) => (g.kind === "flip7" ? g.hit(socket.id) : "Action indisponible."))
  );
  socket.on("stay", (ack?: Ack) =>
    act(ack, (g) => (g.kind === "flip7" ? g.stay(socket.id) : "Action indisponible."))
  );
  socket.on(
    "decide",
    (payload: { targetId?: string; cardId?: string; cardIds?: string[] }, ack?: Ack) =>
      act(ack, (g) => (g.kind === "flip7" ? g.resolveDecision(socket.id, payload) : "Action indisponible."))
  );

  // Spécifiques 6 qui prend.
  socket.on("select", (payload: { value: number }, ack?: Ack) =>
    act(ack, (g) => (g.kind === "sixnimmt" ? g.select(socket.id, payload?.value) : "Action indisponible."))
  );
  socket.on("chooseRow", (payload: { row: number }, ack?: Ack) =>
    act(ack, (g) => (g.kind === "sixnimmt" ? g.chooseRow(socket.id, payload?.row) : "Action indisponible."))
  );

  // --- Déconnexion ---
  socket.on("disconnect", () => {
    const sess = sessions.get(socket.id);
    if (!sess) return;
    const game = rooms.get(sess.code);
    if (game) {
      game.removePlayer(socket.id);
      broadcast(sess.code);
      if (game.playerCount === 0) rooms.delete(sess.code);
    }
    sessions.delete(socket.id);
  });
});

setInterval(() => rooms.cleanup(), 60_000);

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`Flip 7 en écoute sur http://0.0.0.0:${PORT}`);
});
