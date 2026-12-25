import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket("ws://localhost:3000/ws");
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function waitFor(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    const onMessage = (raw) => {
      const message = JSON.parse(String(raw));
      if (predicate(message)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(message);
      }
    };
    ws.on("message", onMessage);
  });
}

test("three players can answer and vote through websocket", async () => {
  const a = await connect();
  const b = await connect();
  const c = await connect();

  a.send(JSON.stringify({ type: "create", playerId: "a", name: "آوا", maxPlayers: 3, rounds: 3 }));
  const joined = await waitFor(a, (message) => message.type === "joined");
  const code = joined.code;

  b.send(JSON.stringify({ type: "join", playerId: "b", name: "بابک", code }));
  c.send(JSON.stringify({ type: "join", playerId: "c", name: "سیما", code }));
  await waitFor(b, (message) => message.type === "joined");
  await waitFor(c, (message) => message.type === "joined");

  a.send(JSON.stringify({ type: "begin_challenges", playerId: "a", code }));
  await waitFor(a, (message) => message.state?.phase === "challenges");

  a.send(JSON.stringify({ type: "submit_challenges", playerId: "a", code, challenges: ["چالش یک آوا برای بازی", "چالش دو آوا برای بازی"] }));
  b.send(JSON.stringify({ type: "submit_challenges", playerId: "b", code, challenges: ["چالش یک بابک برای بازی", "چالش دو بابک برای بازی"] }));
  c.send(JSON.stringify({ type: "submit_challenges", playerId: "c", code, challenges: ["چالش یک سیما برای بازی", "چالش دو سیما برای بازی"] }));
  await waitFor(a, (message) => message.state?.phase === "review");

  a.send(JSON.stringify({ type: "start_game", playerId: "a", code }));
  const started = await waitFor(a, (message) => message.state?.phase === "answering");
  const turn = started.state.currentTurn;
  const sockets = { a, b, c };
  sockets[turn.playerId].send(JSON.stringify({
    type: "answer",
    playerId: turn.playerId,
    code,
    text: `${turn.letter}ازمون`,
  }));

  const voting = await waitFor(a, (message) => message.state?.phase === "voting_answer");
  for (const id of ["a", "b", "c"]) {
    if (id !== voting.state.vote.subjectId) {
      sockets[id].send(JSON.stringify({ type: "vote", playerId: id, code, approve: true }));
    }
  }

  const after = await waitFor(a, (message) => message.state?.phase === "answering" && message.state.currentTurn?.playerId !== turn.playerId);
  const scorer = after.state.players.find((player) => player.id === turn.playerId);
  assert.equal(scorer.answerScore, 2);

  a.close();
  b.close();
  c.close();
});
