import "dotenv/config";
import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { GameError } from "./engine.js";
import { createRoom, findChallengeRoomByTelegramId, getRoom, maybeResolveVote, rememberChallengeRoom, tickRoom } from "./rooms.js";
import { messageUrl, parseInitData, sendStoredChallengeMedia, startTelegramBot } from "./telegram.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const WEBAPP_URL = process.env.WEBAPP_URL || "";

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

let telegramBot = null;

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/config", (_req, res) => {
  res.json({
    telegramReady: Boolean(telegramBot),
    botUsername: telegramBot?.botUsername || "",
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
const clients = new Map();

function send(ws, payload) {
  if (ws.readyState === 1) ws.send(JSON.stringify(payload));
}

function broadcastRoom(room) {
  for (const [ws, meta] of clients.entries()) {
    if (meta.roomCode === room.code) {
      send(ws, { type: "state", state: room.publicState(meta.playerId) });
    }
  }
}

function resolvePlayer(message) {
  if (BOT_TOKEN && message.initData) {
    const parsed = parseInitData(message.initData, BOT_TOKEN);
    if (!parsed?.user) throw new GameError("ورود تلگرام معتبر نیست.");
    const user = parsed.user;
    return {
      id: `tg-${user.id}`,
      name: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || "بازیکن",
      telegramId: user.id,
      chatId: parsed.chat?.id || null,
    };
  }
  if (!message.playerId) throw new GameError("شناسه بازیکن لازم است.");
  return {
    id: String(message.playerId),
    name: String(message.name || "بازیکن"),
    telegramId: null,
    chatId: message.chatId || null,
  };
}

function telegramTargets(room) {
  if (room.chatId) return [room.chatId];
  return room.players.map((player) => player.telegramId).filter(Boolean);
}

async function publishChallengeMedia(room, playerId, media) {
  const player = room.getPlayer(playerId);
  const caption = `چالش ${player.name}: ${room.challengeAction.challenge.text}`;
  const sent = await sendStoredChallengeMedia(telegramBot, telegramTargets(room), media, caption);
  const first = sent[0];
  room.attachChallengeMedia(playerId, {
    kind: media.kind,
    fileId: media.fileId || null,
    text: media.text || "",
    viewUrl: first ? messageUrl(first.chat, first.message_id) : null,
  });
  broadcastRoom(room);
}

wss.on("connection", (ws) => {
  clients.set(ws, { playerId: null, roomCode: null });

  ws.on("message", (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      send(ws, { type: "error", error: "پیام نامعتبر است." });
      return;
    }

    try {
      handleMessage(ws, message);
    } catch (error) {
      const text = error instanceof GameError ? error.message : "خطای داخلی رخ داد.";
      if (!(error instanceof GameError)) console.error(error);
      send(ws, { type: "error", error: text });
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
  });
});

function handleMessage(ws, message) {
  const meta = clients.get(ws);
  const player = resolvePlayer(message);

  if (message.type === "create") {
    const room = createRoom({
      ownerId: player.id,
      ownerName: message.name || player.name,
      maxPlayers: message.maxPlayers,
      rounds: message.rounds,
      telegramId: player.telegramId,
      chatId: player.chatId || message.chatId,
    });
    meta.playerId = player.id;
    meta.roomCode = room.code;
    send(ws, { type: "joined", code: room.code, playerId: player.id });
    broadcastRoom(room);
    return;
  }

  if (message.type === "join") {
    const room = getRoom(message.code);
    room.bindChat(player.chatId || message.chatId);
    room.addPlayer({
      id: player.id,
      name: message.name || player.name,
      telegramId: player.telegramId,
    });
    if (!meta.roomCode) meta.playerId = player.id;
    meta.roomCode = room.code;
    send(ws, { type: "joined", code: room.code, playerId: player.id });
    broadcastRoom(room);
    return;
  }

  if (message.type === "sync") {
    const room = getRoom(message.code || meta.roomCode);
    meta.playerId = player.id;
    meta.roomCode = room.code;
    send(ws, { type: "state", state: room.publicState(player.id) });
    return;
  }

  if (!meta.playerId) meta.playerId = player.id;

  const room = getRoom(message.code || meta.roomCode);
  meta.roomCode = room.code;

  switch (message.type) {
    case "begin_challenges":
      room.startChallengePhase(player.id);
      break;
    case "submit_challenges":
      room.submitChallenges(player.id, message.challenges);
      break;
    case "remove_challenge":
      room.removeChallenge(player.id, message.challengeId);
      break;
    case "start_game":
      room.startGame(player.id);
      break;
    case "answer":
      room.submitAnswer(player.id, message.text);
      break;
    case "vote":
      room.castVote(player.id, message.approve);
      maybeResolveVote(room);
      break;
    case "challenge_text":
      room.attachChallengeMedia(player.id, {
        kind: "text",
        text: String(message.text || "").trim(),
      });
      break;
    case "challenge_done":
      room.markChallengeDone(player.id);
      break;
    case "revive_choice":
      room.chooseRevival(player.id, message.accept);
      break;
    case "leave":
      room.leave(player.id);
      meta.roomCode = null;
      break;
    default:
      throw new GameError("دستور ناشناخته است.");
  }

  broadcastRoom(room);
}

setInterval(() => {
  const seen = new Set();
  for (const meta of clients.values()) {
    if (!meta.roomCode || seen.has(meta.roomCode)) continue;
    seen.add(meta.roomCode);
    try {
      const room = getRoom(meta.roomCode);
      if (tickRoom(room)) broadcastRoom(room);
    } catch {
      // Room may have disappeared.
    }
  }
}, 250);

server.listen(PORT, async () => {
  console.log(`Mini App running on http://localhost:${PORT}`);
  try {
    telegramBot = await startTelegramBot({
      token: BOT_TOKEN,
      webAppUrl: WEBAPP_URL,
      onChallengeStart: ({ telegramId, code }) => rememberChallengeRoom(telegramId, code),
      onChallengeMedia: async ({ telegramId, media, reply }) => {
        const room = findChallengeRoomByTelegramId(telegramId);
        if (!room) {
          await reply("الان نوبت چالش شما نیست.");
          return;
        }
        const player = room.players.find((item) => item.telegramId === telegramId);
        await publishChallengeMedia(room, player.id, media);
        await reply("چالش برای بازیکن‌ها فرستاده شد. به مینی‌اپ برگردید.");
      },
    });
  } catch (error) {
    console.error("Telegram bot failed to start:", error.message);
  }
});
