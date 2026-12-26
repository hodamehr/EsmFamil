import { GameError, GameRoom } from "./engine.js";

const rooms = new Map();
const pendingChallengeRooms = new Map();

function makeCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 4; i += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return rooms.has(code) ? makeCode() : code;
}

export function getRoom(code) {
  const room = rooms.get(String(code || "").toUpperCase());
  if (!room) throw new GameError("اتاق پیدا نشد.");
  return room;
}

export function createRoom({ ownerId, ownerName, maxPlayers, rounds, telegramId, chatId }) {
  const code = makeCode();
  const room = new GameRoom({
    code,
    ownerId,
    maxPlayers: maxPlayers == null || maxPlayers === "" ? undefined : Number(maxPlayers),
    rounds: Number(rounds),
  });
  room.bindChat(chatId);
  room.addPlayer({ id: ownerId, name: ownerName, telegramId });
  rooms.set(code, room);
  return room;
}

export function listRooms() {
  return [...rooms.values()].map((room) => room.snapshot());
}

export function rememberChallengeRoom(telegramId, code) {
  if (!telegramId || !code) return;
  pendingChallengeRooms.set(Number(telegramId), String(code).toUpperCase());
}

function isActiveChallengeRoom(room, telegramId) {
  if (!room || room.phase !== "challenge_perform" || !room.challengeAction) return false;
  const player = room.players.find((item) => item.telegramId === telegramId);
  return Boolean(player && player.id === room.challengeAction.playerId);
}

export function findChallengeRoomByTelegramId(telegramId) {
  const pendingCode = pendingChallengeRooms.get(Number(telegramId));
  if (pendingCode) {
    const pendingRoom = rooms.get(pendingCode);
    if (isActiveChallengeRoom(pendingRoom, telegramId)) return pendingRoom;
  }
  for (const room of rooms.values()) {
    if (isActiveChallengeRoom(room, telegramId)) return room;
  }
  return null;
}

export function maybeResolveVote(room) {
  if (!room.vote || room.vote.closed) return;
  const eligible = room.seatedPlayers().filter((player) => player.id !== room.vote.subjectId);
  const castCount = Object.keys(room.vote.votes).length;
  if (eligible.length > 0 && castCount >= eligible.length) {
    room.resolveVote();
  }
}

export function tickRoom(room) {
  if (!room.deadline || Date.now() < room.deadline) return false;
  if (room.phase === "answering") room.handleAnswerTimeout();
  else if (room.phase === "voting_answer" || room.phase === "voting_challenge") room.handleVoteTimeout();
  else if (room.phase === "challenge_perform") room.handleChallengeTimeout();
  else if (room.phase === "revival_choice") room.handleRevivalChoiceTimeout();
  else room.deadline = null;
  return true;
}
