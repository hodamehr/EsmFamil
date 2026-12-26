import {
  ALL_LETTERS,
  CATEGORIES,
  HARD_LETTERS,
  firstLetter,
  isHardLetter,
  normalizePersian,
} from "./letters.js";

export const ANSWER_MS = 20_000;
export const FAST_ANSWER_MS = 10_000;
export const VOTE_MS = 5_000;
export const CHALLENGE_MS = 45_000;
export const REVIVE_CHOICE_MS = 10_000;
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 20;
export const DEFAULT_ROUNDS = 5;
export const LIFE_FINAL_VALUE = 2;
export const MIN_CHALLENGE_LENGTH = 2;

export function challengesPerPlayer(rounds, playerCount) {
  return Math.round((2 * rounds) / playerCount);
}

export function initialLives(rounds) {
  return Math.floor(rounds / 2);
}

export function votesNeeded(castCount) {
  return Math.floor(castCount / 2) + 1;
}

function now() {
  return Date.now();
}

function pick(list, rng) {
  return list[Math.floor(rng() * list.length)];
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = "GameError";
  }
}

export class GameRoom {
  constructor({
    code,
    ownerId,
    maxPlayers = MAX_PLAYERS,
    rounds = DEFAULT_ROUNDS,
    rng = Math.random,
  }) {
    const roomLimit = Number(maxPlayers) || MAX_PLAYERS;
    if (roomLimit < MIN_PLAYERS) {
      throw new GameError("بازی حداقل ۳ بازیکن لازم دارد.");
    }
    if (rounds < 3 || rounds > 7) {
      throw new GameError("تعداد دور باید بین ۳ تا ۷ باشد.");
    }

    this.code = code;
    this.ownerId = ownerId;
    this.maxPlayers = Math.min(roomLimit, MAX_PLAYERS);
    this.rounds = rounds;
    this.rng = rng;
    this.phase = "lobby";
    this.players = [];
    this.challengePool = [];
    this.usedChallenges = [];
    this.currentRound = 0;
    this.turnOrderIndex = 0;
    this.playedThisRound = new Set();
    this.currentTurn = null;
    this.vote = null;
    this.challengeAction = null;
    this.revival = null;
    this.roundChallengeQueue = [];
    this.log = [];
    this.winners = [];
    this.createdAt = now();
    this.deadline = null;
    this.lastChallengeRemoval = null;
    this.chatId = null;
  }

  bindChat(chatId) {
    if (chatId) this.chatId = chatId;
  }

  addPlayer({ id, name, telegramId = null }) {
    if (this.phase !== "lobby") {
      throw new GameError("ورود فقط قبل از شروع بازی ممکن است.");
    }
    if (this.players.some((player) => player.id === id)) {
      return this.getPlayer(id);
    }
    if (this.players.length >= this.maxPlayers) {
      throw new GameError("اتاق پر است.");
    }
    const player = {
      id,
      telegramId,
      name: String(name || "بازیکن").trim() || "بازیکن",
      lives: 0,
      answerScore: 0,
      roundScore: 0,
      eliminated: false,
      left: false,
      permanentlyOut: false,
      reviveUsed: false,
      gotHardLetter: false,
      forceHardNext: false,
      submittedChallenges: [],
      needsChallengeReplace: 0,
    };
    this.players.push(player);
    this.pushLog(`${player.name} وارد اتاق شد.`);
    return player;
  }

  getPlayer(id) {
    const player = this.players.find((item) => item.id === id);
    if (!player) throw new GameError("بازیکن پیدا نشد.");
    return player;
  }

  activePlayers() {
    return this.players.filter((player) => !player.eliminated && !player.left && !player.permanentlyOut);
  }

  seatedPlayers() {
    return this.players.filter((player) => !player.left);
  }

  requiredChallenges() {
    const playerCount = this.phase === "lobby"
      ? Math.max(this.players.length, MIN_PLAYERS)
      : this.players.length;
    return challengesPerPlayer(this.rounds, playerCount);
  }

  startChallengePhase(actorId) {
    this.assertOwner(actorId);
    if (this.phase !== "lobby") throw new GameError("بازی از لابی شروع نشده است.");
    if (this.players.length < MIN_PLAYERS) {
      throw new GameError("حداقل ۳ بازیکن لازم است.");
    }
    this.maxPlayers = this.players.length;
    this.phase = "challenges";
    this.pushLog("ثبت چالش‌ها شروع شد.");
  }

  submitChallenges(playerId, texts) {
    if (this.phase !== "challenges" && this.phase !== "review") {
      throw new GameError("الان زمان ثبت چالش نیست.");
    }
    const player = this.getPlayer(playerId);
    const needed = player.submittedChallenges.length === 0
      ? this.requiredChallenges()
      : player.needsChallengeReplace;
    if (needed <= 0) throw new GameError("چالش‌های شما کامل است.");

    const cleaned = (texts || []).map((text) => normalizePersian(text)).filter(Boolean);
    if (cleaned.length !== needed) {
      throw new GameError(`باید دقیقاً ${needed} چالش بفرستید.`);
    }
    for (const text of cleaned) {
      if (text.length < MIN_CHALLENGE_LENGTH) {
        throw new GameError("هر چالش باید حداقل ۲ حرف باشد.");
      }
    }
    const existing = new Set(
      this.players.flatMap((item) => item.submittedChallenges.map((challenge) => challenge.text)),
    );
    for (const text of cleaned) {
      if (existing.has(text)) throw new GameError("چالش تکراری پذیرفته نمی‌شود.");
      existing.add(text);
    }

    for (const text of cleaned) {
      const challenge = {
        id: `${player.id}-${player.submittedChallenges.length + 1}-${now()}`,
        text,
        authorId: player.id,
      };
      player.submittedChallenges.push(challenge);
    }
    player.needsChallengeReplace = 0;
    this.pushLog(`${player.name} چالش‌هایش را ثبت کرد.`);

    if (this.players.every((item) => item.submittedChallenges.length === this.requiredChallenges())) {
      this.phase = "review";
      this.rebuildPoolFromSubmissions();
      this.pushLog("همه چالش‌ها ثبت شد. سازنده می‌تواند بررسی کند.");
    } else {
      this.phase = "challenges";
    }
  }

  rebuildPoolFromSubmissions() {
    this.challengePool = this.players.flatMap((player) =>
      player.submittedChallenges.map((challenge) => ({ ...challenge })),
    );
  }

  removeChallenge(actorId, challengeId) {
    this.assertOwner(actorId);
    if (this.phase !== "review") throw new GameError("حذف چالش فقط در مرحله بررسی ممکن است.");
    const owner = this.players.find((player) =>
      player.submittedChallenges.some((challenge) => challenge.id === challengeId),
    );
    if (!owner) throw new GameError("چالش پیدا نشد.");
    const removed = owner.submittedChallenges.find((challenge) => challenge.id === challengeId);
    owner.submittedChallenges = owner.submittedChallenges.filter((challenge) => challenge.id !== challengeId);
    owner.needsChallengeReplace += 1;
    this.phase = "challenges";
    this.rebuildPoolFromSubmissions();
    this.lastChallengeRemoval = {
      authorId: owner.id,
      text: removed.text,
      at: now(),
    };
    this.pushLog(`یک چالش ${owner.name} حذف شد و باید جایگزین شود.`);
  }

  startGame(actorId) {
    this.assertOwner(actorId);
    if (this.phase !== "review") throw new GameError("اول باید همه چالش‌ها ثبت و بررسی شوند.");
    if (this.players.some((player) => player.needsChallengeReplace > 0)) {
      throw new GameError("هنوز چالش جایگزین ثبت نشده است.");
    }
    this.rebuildPoolFromSubmissions();
    const lives = initialLives(this.rounds);
    for (const player of this.players) {
      player.lives = lives;
      player.answerScore = 0;
      player.roundScore = 0;
      player.eliminated = false;
      player.permanentlyOut = false;
      player.reviveUsed = false;
      player.gotHardLetter = false;
      player.forceHardNext = false;
    }
    this.currentRound = 1;
    this.turnOrderIndex = 0;
    this.winners = [];
    this.pushLog(`بازی با ${this.rounds} دور و ${lives} جان شروع شد.`);
    this.beginRound();
  }

  beginRound() {
    this.playedThisRound = new Set();
    for (const player of this.players) player.roundScore = 0;
    this.pushLog(`دور ${this.currentRound} شروع شد.`);
    this.beginNextTurn();
  }

  beginNextTurn() {
    this.vote = null;
    this.challengeAction = null;
    this.revival = null;
    this.currentTurn = null;

    const next = this.findNextTurnPlayer();
    if (!next) {
      this.endRound();
      return;
    }

    const letter = this.pickLetter(next);
    const category = pick(CATEGORIES, this.rng);
    this.currentTurn = {
      playerId: next.id,
      letter,
      category,
      startedAt: now(),
      answeredAt: null,
      answer: "",
      elapsedMs: null,
      autoRejected: false,
    };
    this.phase = "answering";
    this.deadline = now() + ANSWER_MS;
    this.pushLog(`نوبت ${next.name}: حرف ${letter}، دسته ${category}`);
  }

  findNextTurnPlayer() {
    const total = this.players.length;
    for (let step = 0; step < total; step += 1) {
      const index = (this.turnOrderIndex + step) % total;
      const player = this.players[index];
      if (player.left || player.eliminated || player.permanentlyOut) continue;
      if (this.playedThisRound.has(player.id)) continue;
      this.turnOrderIndex = (index + 1) % total;
      return player;
    }
    return null;
  }

  pickLetter(player) {
    const mustHard = !player.gotHardLetter && (player.forceHardNext || this.currentRound === this.rounds);
    const letter = mustHard ? pick(HARD_LETTERS, this.rng) : pick(ALL_LETTERS, this.rng);
    if (isHardLetter(letter)) {
      player.gotHardLetter = true;
      player.forceHardNext = false;
    }
    return letter;
  }

  submitAnswer(playerId, text) {
    if (this.phase !== "answering" || !this.currentTurn) {
      throw new GameError("الان نوبت پاسخ نیست.");
    }
    if (this.currentTurn.playerId !== playerId) {
      throw new GameError("نوبت شما نیست.");
    }
    const answer = normalizePersian(text);
    if (!answer) throw new GameError("پاسخ خالی است.");

    this.currentTurn.answer = answer;
    this.currentTurn.answeredAt = now();
    this.currentTurn.elapsedMs = this.currentTurn.answeredAt - this.currentTurn.startedAt;

    if (firstLetter(answer) !== this.currentTurn.letter) {
      this.currentTurn.autoRejected = true;
      this.pushLog(`پاسخ ${this.getPlayer(playerId).name} با حرف نوبت شروع نشد.`);
      this.applyAnswerResult(false);
      return;
    }

    this.startVote("answer", playerId, {
      answer,
      letter: this.currentTurn.letter,
      category: this.currentTurn.category,
    });
  }

  handleAnswerTimeout() {
    if (this.phase !== "answering" || !this.currentTurn) return;
    this.currentTurn.answer = "";
    this.currentTurn.elapsedMs = ANSWER_MS;
    this.pushLog(`${this.getPlayer(this.currentTurn.playerId).name} در زمان مقرر پاسخ نداد.`);
    this.applyAnswerResult(false);
  }

  startVote(kind, subjectId, payload) {
    this.phase = kind === "answer" ? "voting_answer" : "voting_challenge";
    this.vote = {
      kind,
      subjectId,
      payload,
      votes: {},
      extended: false,
      startedAt: now(),
    };
    this.deadline = now() + VOTE_MS;
  }

  castVote(playerId, approve) {
    if (!this.vote || (this.phase !== "voting_answer" && this.phase !== "voting_challenge")) {
      throw new GameError("الان رأی‌گیری فعال نیست.");
    }
    if (playerId === this.vote.subjectId) {
      throw new GameError("نمی‌توانید به خودتان رأی بدهید.");
    }
    const player = this.getPlayer(playerId);
    if (player.left) throw new GameError("بازیکن خارج‌شده رأی ندارد.");
    if (this.vote.votes[playerId] !== undefined) {
      throw new GameError("رأی شما قبلاً ثبت شده است.");
    }
    this.vote.votes[playerId] = Boolean(approve);
  }

  handleVoteTimeout() {
    if (!this.vote) return;
    const castCount = Object.keys(this.vote.votes).length;
    if (castCount < 2 && !this.vote.extended) {
      this.vote.extended = true;
      this.deadline = now() + VOTE_MS;
      this.pushLog("چون کمتر از ۲ رأی ثبت شد، مهلت یک‌بار تمدید شد.");
      return;
    }
    this.resolveVote();
  }

  resolveVote() {
    if (!this.vote) return;
    const values = Object.values(this.vote.votes);
    const castCount = values.length;
    const yesCount = values.filter(Boolean).length;
    const approved = castCount > 0 && yesCount >= votesNeeded(castCount);
    const kind = this.vote.kind;
    this.vote.result = { approved, castCount, yesCount };
    this.vote = { ...this.vote, closed: true };

    if (kind === "answer") {
      this.applyAnswerResult(approved);
      return;
    }
    this.applyChallengeResult(approved);
  }

  applyAnswerResult(approved) {
    const turn = this.currentTurn;
    const player = this.getPlayer(turn.playerId);
    this.playedThisRound.add(player.id);

    if (approved) {
      const points = turn.elapsedMs <= FAST_ANSWER_MS ? 2 : 1;
      player.answerScore += points;
      player.roundScore += points;
      this.pushLog(`${player.name} ${points} امتیاز گرفت.`);
    } else {
      this.pushLog(`پاسخ ${player.name} رد شد.`);
      this.loseLife(player);
    }

    this.vote = null;
    this.currentTurn = null;
    this.deadline = null;

    if (player.lives <= 0) {
      this.offerRevival(player);
      return;
    }
    this.beginNextTurn();
  }

  loseLife(player) {
    player.lives = Math.max(0, player.lives - 1);
    if (player.lives === 0) {
      player.eliminated = true;
      this.pushLog(`${player.name} از بازی فعال خارج شد.`);
    }
  }

  offerRevival(player) {
    if (player.reviveUsed || player.left || this.challengePool.length < 2) {
      player.permanentlyOut = true;
      player.eliminated = true;
      this.pushLog(`${player.name} امکان احیا ندارد.`);
      this.beginNextTurn();
      return;
    }
    this.phase = "revival_choice";
    this.revival = { playerId: player.id, step: 0, accepted: false };
    this.deadline = now() + REVIVE_CHOICE_MS;
    this.pushLog(`${player.name} می‌تواند برای احیا تصمیم بگیرد.`);
  }

  chooseRevival(playerId, accept) {
    if (this.phase !== "revival_choice" || !this.revival) {
      throw new GameError("الان پیشنهاد احیا فعال نیست.");
    }
    if (this.revival.playerId !== playerId) {
      throw new GameError("این پیشنهاد برای شما نیست.");
    }
    if (!accept) {
      this.failRevival("بازیکن وارد احیا نشد.");
      return;
    }
    if (this.challengePool.length < 2) {
      this.failRevival("چالش کافی برای احیا نمانده است.");
      return;
    }
    this.revival.accepted = true;
    this.revival.step = 1;
    this.startChallenge("revival", playerId);
  }

  handleRevivalChoiceTimeout() {
    if (this.phase !== "revival_choice") return;
    this.failRevival("زمان تصمیم احیا تمام شد.");
  }

  startChallenge(source, playerId) {
    if (this.challengePool.length === 0) {
      throw new GameError("مخزن چالش خالی است.");
    }
    const index = Math.floor(this.rng() * this.challengePool.length);
    const [challenge] = this.challengePool.splice(index, 1);
    this.usedChallenges.push(challenge);
    this.challengeAction = {
      source,
      playerId,
      challenge,
      startedAt: now(),
      done: false,
      media: null,
    };
    this.phase = "challenge_perform";
    this.deadline = now() + CHALLENGE_MS;
    this.pushLog(`${this.getPlayer(playerId).name} باید چالش را انجام دهد.`);
  }

  attachChallengeMedia(playerId, media) {
    if (this.phase !== "challenge_perform" || !this.challengeAction) {
      throw new GameError("الان چالشی برای ارسال نیست.");
    }
    if (this.challengeAction.playerId !== playerId) {
      throw new GameError("این چالش مال شما نیست.");
    }
    if (media?.kind === "text" && !String(media.text || "").trim()) {
      throw new GameError("متن چالش خالی است.");
    }
    this.challengeAction.media = media;
    this.pushLog(`${this.getPlayer(playerId).name} چالش را فرستاد.`);
  }

  markChallengeDone(playerId) {
    if (this.phase !== "challenge_perform" || !this.challengeAction) {
      throw new GameError("الان چالشی برای انجام نیست.");
    }
    if (this.challengeAction.playerId !== playerId) {
      throw new GameError("این چالش مال شما نیست.");
    }
    this.challengeAction.done = true;
    this.startVote("challenge", playerId, {
      text: this.challengeAction.challenge.text,
      source: this.challengeAction.source,
      media: this.challengeAction.media,
    });
  }

  handleChallengeTimeout() {
    if (this.phase !== "challenge_perform") return;
    this.pushLog("چالش در زمان مقرر انجام نشد.");
    this.applyChallengeResult(false);
  }

  applyChallengeResult(approved) {
    const action = this.challengeAction;
    const player = this.getPlayer(action.playerId);
    this.vote = null;
    this.challengeAction = null;
    this.deadline = null;

    if (action.source === "round") {
      if (approved) {
        player.lives += 1;
        player.eliminated = false;
        this.pushLog(`${player.name} با چالش تأییدشده ۱ جان گرفت.`);
      } else {
        this.pushLog(`چالش ${player.name} رد شد.`);
      }
      this.continueRoundChallenges();
      return;
    }

    if (!approved) {
      this.failRevival("یکی از چالش‌های احیا رد شد.");
      return;
    }
    if (this.revival.step < 2) {
      this.revival.step = 2;
      this.startChallenge("revival", player.id);
      return;
    }
    player.lives = 2;
    player.eliminated = false;
    player.permanentlyOut = false;
    player.reviveUsed = true;
    if (!player.gotHardLetter) player.forceHardNext = true;
    this.revival = null;
    this.pushLog(`${player.name} احیا شد و ۲ جان گرفت.`);
    this.beginNextTurn();
  }

  failRevival(reason) {
    const player = this.getPlayer(this.revival.playerId);
    player.reviveUsed = true;
    player.eliminated = true;
    player.permanentlyOut = true;
    player.lives = 0;
    this.revival = null;
    this.challengeAction = null;
    this.vote = null;
    this.deadline = null;
    this.pushLog(`${player.name} احیا نشد. ${reason}`);
    this.beginNextTurn();
  }

  endRound() {
    const active = this.activePlayers();
    this.pushLog(`دور ${this.currentRound} تمام شد.`);
    if (active.length === 0) {
      this.finishGame();
      return;
    }

    const lowest = Math.min(...active.map((player) => player.roundScore));
    const bottoms = this.players.filter(
      (player) => active.includes(player) && player.roundScore === lowest,
    );

    if (this.challengePool.length < bottoms.length) {
      this.pushLog("مخزن برای چالش همه نفرات ته جدول کافی نبود.");
      this.advanceRoundOrFinish();
      return;
    }

    this.roundChallengeQueue = bottoms.map((player) => player.id);
    this.continueRoundChallenges();
  }

  continueRoundChallenges() {
    const nextId = this.roundChallengeQueue.shift();
    if (!nextId) {
      this.advanceRoundOrFinish();
      return;
    }
    this.startChallenge("round", nextId);
  }

  advanceRoundOrFinish() {
    if (this.currentRound >= this.rounds || this.activePlayers().length === 0) {
      this.finishGame();
      return;
    }
    this.currentRound += 1;
    this.turnOrderIndex = 0;
    this.beginRound();
  }

  finishGame() {
    this.phase = "finished";
    this.deadline = null;
    this.currentTurn = null;
    this.vote = null;
    this.challengeAction = null;
    this.revival = null;
    const ranked = this.seatedPlayers()
      .map((player) => ({
        id: player.id,
        name: player.name,
        answerScore: player.answerScore,
        lives: player.lives,
        finalScore: player.answerScore + player.lives * LIFE_FINAL_VALUE,
      }))
      .sort((a, b) => {
        if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
        if (b.lives !== a.lives) return b.lives - a.lives;
        return b.answerScore - a.answerScore;
      });

    const best = ranked[0];
    this.winners = ranked.filter(
      (player) =>
        player.finalScore === best.finalScore &&
        player.lives === best.lives &&
        player.answerScore === best.answerScore,
    );
    this.ranking = ranked;
    this.pushLog("بازی تمام شد.");
  }

  leave(playerId) {
    const player = this.getPlayer(playerId);
    if (this.phase === "lobby") {
      this.players = this.players.filter((item) => item.id !== playerId);
      if (this.ownerId === playerId) this.transferOwner();
      this.pushLog(`${player.name} از لابی خارج شد.`);
      return;
    }

    player.left = true;
    player.eliminated = true;
    player.permanentlyOut = true;
    this.pushLog(`${player.name} بازی را ترک کرد و حذف شد.`);
    if (this.ownerId === playerId) this.transferOwner();

    if (this.currentTurn?.playerId === playerId && this.phase === "answering") {
      this.handleAnswerTimeout();
      return;
    }
    if (this.revival?.playerId === playerId && this.phase === "revival_choice") {
      this.failRevival("بازیکن بازی را ترک کرد.");
      return;
    }
    if (this.challengeAction?.playerId === playerId && this.phase === "challenge_perform") {
      this.handleChallengeTimeout();
    }
  }

  transferOwner() {
    const candidates = this.seatedPlayers();
    if (candidates.length === 0) {
      this.ownerId = null;
      return;
    }
    const next = pick(candidates, this.rng);
    this.ownerId = next.id;
    this.pushLog(`${next.name} مالک جدید بازی شد.`);
  }

  assertOwner(actorId) {
    if (this.ownerId !== actorId) throw new GameError("فقط سازنده می‌تواند این کار را انجام دهد.");
  }

  pushLog(text) {
    this.log.push({ at: now(), text });
    if (this.log.length > 80) this.log.shift();
  }

  publicState(viewerId) {
    const viewer = this.players.find((player) => player.id === viewerId) || null;
    return {
      code: this.code,
      phase: this.phase,
      ownerId: this.ownerId,
      maxPlayers: this.maxPlayers,
      rounds: this.rounds,
      currentRound: this.currentRound,
      requiredChallenges: this.requiredChallenges(),
      initialLives: initialLives(this.rounds),
      challengePoolCount: this.challengePool.length,
      deadline: this.deadline,
      serverNow: now(),
      players: this.players.map((player) => ({
        id: player.id,
        name: player.name,
        lives: player.lives,
        answerScore: player.answerScore,
        roundScore: player.roundScore,
        eliminated: player.eliminated,
        left: player.left,
        permanentlyOut: player.permanentlyOut,
        reviveUsed: player.reviveUsed,
        submittedCount: player.submittedChallenges.length,
        needsChallengeReplace: player.needsChallengeReplace,
        isOwner: player.id === this.ownerId,
        isYou: player.id === viewerId,
      })),
      you: viewer
        ? {
            id: viewer.id,
            name: viewer.name,
            isOwner: viewer.id === this.ownerId,
            submittedChallenges: viewer.submittedChallenges,
            needsChallengeReplace: viewer.needsChallengeReplace,
            notice:
              viewer.needsChallengeReplace > 0
                ? {
                    type: "challenge_removed",
                    text: "چالش شما توسط سازنده حذف شد. باید دوباره چالش بدهید.",
                    count: viewer.needsChallengeReplace,
                    removedText: this.lastChallengeRemoval?.authorId === viewer.id
                      ? this.lastChallengeRemoval.text
                      : "",
                  }
                : null,
            canVote:
              Boolean(this.vote) &&
              !this.vote.closed &&
              viewer.id !== this.vote.subjectId &&
              !viewer.left &&
              this.vote.votes[viewer.id] === undefined,
            hasVoted: Boolean(this.vote?.votes[viewer.id] !== undefined),
          }
        : null,
      currentTurn: this.currentTurn
        ? {
            playerId: this.currentTurn.playerId,
            playerName: this.getPlayer(this.currentTurn.playerId).name,
            letter: this.currentTurn.letter,
            category: this.currentTurn.category,
            answer: this.phase === "answering" ? "" : this.currentTurn.answer,
            elapsedMs: this.currentTurn.elapsedMs,
            autoRejected: this.currentTurn.autoRejected,
          }
        : null,
      vote: this.vote
        ? {
            kind: this.vote.kind,
            subjectId: this.vote.subjectId,
            subjectName: this.getPlayer(this.vote.subjectId).name,
            payload: this.vote.payload,
            extended: this.vote.extended,
            castCount: Object.keys(this.vote.votes).length,
            closed: Boolean(this.vote.closed),
            result: this.vote.result || null,
          }
        : null,
      challengeAction: this.challengeAction
        ? {
            source: this.challengeAction.source,
            playerId: this.challengeAction.playerId,
            playerName: this.getPlayer(this.challengeAction.playerId).name,
            text: this.challengeAction.challenge.text,
            media: this.challengeAction.media,
          }
        : null,
      revival: this.revival
        ? {
            playerId: this.revival.playerId,
            playerName: this.getPlayer(this.revival.playerId).name,
            step: this.revival.step,
          }
        : null,
      reviewChallenges:
        this.phase === "review" && viewerId === this.ownerId
          ? this.players.flatMap((player) =>
              player.submittedChallenges.map((challenge) => ({
                id: challenge.id,
                text: challenge.text,
                authorName: player.name,
              })),
            )
          : [],
      ranking: this.ranking || [],
      winners: this.winners,
      log: this.log.slice(-12),
    };
  }

  snapshot() {
    return clone({
      code: this.code,
      phase: this.phase,
      currentRound: this.currentRound,
      pool: this.challengePool.length,
    });
  }
}
