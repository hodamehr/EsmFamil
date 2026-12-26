import test from "node:test";
import assert from "node:assert/strict";
import {
  GameRoom,
  challengesPerPlayer,
  initialLives,
  votesNeeded,
} from "../server/engine.js";
import { firstLetter, normalizePersian } from "../server/letters.js";

function makeRoom() {
  const room = new GameRoom({
    code: "TEST",
    ownerId: "p1",
    maxPlayers: 3,
    rounds: 3,
    rng: () => 0,
  });
  room.addPlayer({ id: "p1", name: "یک" });
  room.addPlayer({ id: "p2", name: "دو" });
  room.addPlayer({ id: "p3", name: "سه" });
  return room;
}

function fillChallenges(room) {
  room.startChallengePhase("p1");
  room.submitChallenges("p1", ["چالش اول بازیکن یک برای تست", "چالش دوم بازیکن یک برای تست"]);
  room.submitChallenges("p2", ["چالش اول بازیکن دو برای تست", "چالش دوم بازیکن دو برای تست"]);
  room.submitChallenges("p3", ["چالش اول بازیکن سه برای تست", "چالش دوم بازیکن سه برای تست"]);
}

test("challenge count and lives follow the rules", () => {
  assert.equal(challengesPerPlayer(10, 3), 7);
  assert.equal(challengesPerPlayer(10, 8), 3);
  assert.equal(challengesPerPlayer(5, 3), 3);
  assert.equal(initialLives(5), 2);
  assert.equal(initialLives(3), 1);
  assert.equal(votesNeeded(3), 2);
});

test("lobby starts with whoever joined once at least three are in", () => {
  const room = new GameRoom({
    code: "OPEN",
    ownerId: "p1",
    rounds: 3,
    rng: () => 0,
  });
  room.addPlayer({ id: "p1", name: "یک" });
  room.addPlayer({ id: "p2", name: "دو" });
  assert.throws(() => room.startChallengePhase("p1"), /حداقل ۳ بازیکن/);
  room.addPlayer({ id: "p3", name: "سه" });
  room.addPlayer({ id: "p4", name: "چهار" });
  assert.equal(room.players.length, 4);
  assert.equal(room.requiredChallenges(), 2);
  room.startChallengePhase("p1");
  assert.equal(room.phase, "challenges");
  assert.equal(room.maxPlayers, 4);
  assert.throws(() => room.addPlayer({ id: "p5", name: "پنج" }), /ورود فقط قبل از شروع/);
});

test("short two-letter challenges are accepted", () => {
  const room = makeRoom();
  room.startChallengePhase("p1");
  room.submitChallenges("p1", ["رو", "نه"]);
  assert.equal(room.getPlayer("p1").submittedChallenges.length, 2);
});

test("arabic yeh and kaf equal persian letters", () => {
  assert.equal(normalizePersian("كيك"), "کیک");
  assert.equal(firstLetter("آلو"), "ا");
  assert.equal(firstLetter("  ياس "), "ی");
});

test("wrong starting letter is rejected without vote", () => {
  const room = makeRoom();
  fillChallenges(room);
  room.startGame("p1");
  const letter = room.currentTurn.letter;
  const wrong = letter === "ا" ? "موز" : "انار";
  room.submitAnswer(room.currentTurn.playerId, wrong);
  const player = room.getPlayer(room.playedThisRound.values().next().value);
  assert.equal(player.answerScore, 0);
  assert.equal(player.lives, 0);
});

test("fast approved answer scores two points", () => {
  const room = makeRoom();
  fillChallenges(room);
  room.startGame("p1");
  const turnPlayer = room.currentTurn.playerId;
  const letter = room.currentTurn.letter;
  room.submitAnswer(turnPlayer, `${letter}نار`);
  assert.equal(room.phase, "voting_answer");
  for (const player of room.players) {
    if (player.id !== turnPlayer) room.castVote(player.id, true);
  }
  room.resolveVote();
  assert.equal(room.getPlayer(turnPlayer).answerScore, 2);
  assert.equal(room.getPlayer(turnPlayer).lives, 1);
});

test("challenge media stays visible for voting", () => {
  const room = makeRoom();
  fillChallenges(room);
  room.startGame("p1");
  room.startChallenge("round", "p1");
  room.attachChallengeMedia("p1", { kind: "text", text: "سلام" });
  room.markChallengeDone("p1");
  assert.equal(room.phase, "voting_challenge");
  assert.equal(room.publicState("p2").vote.payload.media.text, "سلام");
});

test("removed challenge asks its author to submit again", () => {
  const room = makeRoom();
  fillChallenges(room);
  const challengeId = room.getPlayer("p2").submittedChallenges[0].id;
  room.removeChallenge("p1", challengeId);
  assert.equal(room.phase, "challenges");
  assert.equal(room.getPlayer("p2").needsChallengeReplace, 1);
  assert.equal(room.publicState("p2").you.notice.type, "challenge_removed");
  assert.equal(room.publicState("p1").you.notice, null);
});

test("vote extends once when fewer than two votes are cast", () => {
  const room = makeRoom();
  fillChallenges(room);
  room.startGame("p1");
  const turnPlayer = room.currentTurn.playerId;
  room.submitAnswer(turnPlayer, `${room.currentTurn.letter}نار`);
  room.castVote(room.players.find((player) => player.id !== turnPlayer).id, true);
  room.handleVoteTimeout();
  assert.equal(room.vote.extended, true);
  room.handleVoteTimeout();
  assert.equal(room.getPlayer(turnPlayer).answerScore, 2);
});
