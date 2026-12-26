const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const screen = document.getElementById("screen");
const toast = document.getElementById("toast");
const roomBadge = document.getElementById("roomBadge");
const alertModal = document.getElementById("alertModal");
const alertText = document.getElementById("alertText");
const alertOk = document.getElementById("alertOk");

alertOk.onclick = () => alertModal.classList.add("hidden");

const localMode = !tg?.initData;
const state = {
  ws: null,
  playerId: localStorage.getItem("ef_player_id") || crypto.randomUUID(),
  name: localStorage.getItem("ef_name") || (tg?.initDataUnsafe?.user?.first_name ?? ""),
  roomCode: localStorage.getItem("ef_room") || "",
  game: null,
  demoSeat: null,
  demoPlayers: [],
  seenNoticeKey: "",
  demoBusy: false,
  botUsername: "",
  telegramReady: false,
};

localStorage.setItem("ef_player_id", state.playerId);

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  setTimeout(() => toast.classList.add("hidden"), 2600);
}

function notifyChallengeRemoval(game) {
  const notice = game?.you?.notice;
  if (!notice) return;
  const key = `${game.you.id}:${notice.type}:${notice.count}:${notice.removedText || ""}`;
  if (state.seenNoticeKey === key) return;
  state.seenNoticeKey = key;
  const text = notice.removedText
    ? `${notice.text}\nچالش حذف‌شده: ${notice.removedText}`
    : notice.text;
  if (tg?.initData && tg.showAlert) {
    tg.showAlert(text);
    tg.HapticFeedback?.notificationOccurred("warning");
  } else {
    alertText.textContent = text;
    alertModal.classList.remove("hidden");
    showToast(notice.text);
  }
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    const config = await response.json();
    state.botUsername = config.botUsername || "";
    state.telegramReady = Boolean(config.telegramReady);
    if (state.game?.phase === "lobby") render();
  } catch {
    state.telegramReady = false;
  }
}

function inviteCode() {
  const fromStart = String(tg?.initDataUnsafe?.start_param || "");
  const fromQuery = new URLSearchParams(location.search).get("room") || "";
  const code = (fromStart || fromQuery).toUpperCase().replace(/[^A-Z0-9]/g, "");
  return code.length === 4 ? code : "";
}

function connect() {
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  state.ws = new WebSocket(`${protocol}://${location.host}/ws`);
  state.ws.addEventListener("open", () => {
    const invited = inviteCode();
    if (invited) {
      state.roomCode = "";
      localStorage.removeItem("ef_room");
      send({ type: "join", code: invited });
      return;
    }
    if (state.roomCode) send({ type: "sync", code: state.roomCode });
    else render();
  });
  state.ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.type === "error") {
      showToast(message.error);
      if (message.error === "اتاق پیدا نشد.") {
        state.roomCode = "";
        state.game = null;
        localStorage.removeItem("ef_room");
        render();
      }
    }
    if (message.type === "joined") {
      state.roomCode = message.code;
      localStorage.setItem("ef_room", message.code);
      if (!state.demoPlayers.length && message.playerId) {
        state.playerId = message.playerId;
        localStorage.setItem("ef_player_id", state.playerId);
      }
      if (state.demoPlayers.length === 3 && message.playerId === state.demoPlayers[0].id) {
        sendAs(state.demoPlayers[1], { type: "join", code: message.code });
        sendAs(state.demoPlayers[2], { type: "join", code: message.code });
        send({ type: "sync", code: message.code });
      }
    }
    if (message.type === "state") {
      state.game = message.state;
      notifyChallengeRemoval(message.state);
      render();
      autoFillDemo(message.state);
    }
  });
  state.ws.addEventListener("close", () => {
    setTimeout(connect, 800);
  });
}

function send(payload) {
  if (!state.ws || state.ws.readyState !== 1) {
    showToast("اتصال برقرار نیست.");
    return;
  }
  const body = {
    ...payload,
    playerId: state.demoSeat || state.playerId,
    name: currentName(),
    initData: tg?.initData || "",
    chatId: tg?.initDataUnsafe?.chat?.id || null,
    code: payload.code || state.roomCode,
  };
  state.ws.send(JSON.stringify(body));
}

function mediaPreview(media) {
  if (!media) return "";
  if (media.kind === "text" && media.text) {
    return `<p class="challenge-text">${media.text}</p>`;
  }
  if (media.kind === "image" || media.kind === "audio") {
    const label = media.kind === "image" ? "عکس چالش در تلگرام ارسال شد." : "صدای چالش در تلگرام ارسال شد.";
    const link = media.viewUrl
      ? `<button class="btn-secondary" id="viewMediaBtn" style="width:100%;margin-top:10px">دیدن در تلگرام</button>`
      : "";
    return `<p class="challenge-text">${label}</p>${link}`;
  }
  return "";
}

function sendChallengeText() {
  const text = document.getElementById("challengeText")?.value.trim() || "";
  if (!text) {
    showToast("متن چالش را بنویسید.");
    return;
  }
  send({ type: "challenge_text", text });
}

function roomInviteLink(code) {
  if (state.botUsername) return `https://t.me/${state.botUsername}?startapp=${code}`;
  return `${location.origin}/?room=${code}`;
}

function shareRoom(code) {
  const link = roomInviteLink(code);
  const text = `بیا اسم‌وفامیل چالشی بازی کنیم.\nکد اتاق: ${code}`;
  if (typeof tg?.shareURL === "function") {
    tg.shareURL(link, text);
    return;
  }
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
  if (tg?.openTelegramLink) tg.openTelegramLink(share);
  else window.open(share, "_blank");
}

function openTelegramChallengeSend() {
  if (!state.botUsername) {
    showToast("ربات تلگرام هنوز وصل نشده است.");
    return;
  }
  const url = `https://t.me/${state.botUsername}?start=challenge_${state.roomCode}`;
  if (tg?.openTelegramLink) tg.openTelegramLink(url);
  else window.open(url, "_blank");
}

function openTelegramMedia(url) {
  if (!url) return;
  if (tg?.openTelegramLink) tg.openTelegramLink(url);
  else window.open(url, "_blank");
}

function currentName() {
  if (state.demoSeat) {
    const seat = state.demoPlayers.find((player) => player.id === state.demoSeat);
    if (seat) return seat.name;
  }
  return state.name || "بازیکن";
}

function currentYouId() {
  if (state.demoSeat) return state.demoSeat;
  return state.game?.you?.id || state.playerId;
}

function viewerIsOwner(game) {
  if (game?.you?.isOwner) return true;
  return Boolean(game?.players?.some((player) => player.isYou && player.isOwner));
}

function remainingSeconds() {
  if (!state.game?.deadline) return 0;
  const drift = Date.now() - (state.game.serverNow || Date.now());
  return Math.max(0, Math.ceil((state.game.deadline - Date.now() + drift) / 1000));
}

function playerList(game, { lobby = false } = {}) {
  return `
    <div class="players">
      ${game.players.map((player, index) => `
        <div class="player ${player.eliminated || player.left ? "out" : ""} ${player.isYou ? "you" : ""}">
          <strong>${lobby ? `${index + 1}. ` : ""}${player.name}${player.isYou ? " · شما" : ""}${player.isOwner ? " · سازنده" : ""}</strong>
          <span>${lobby ? "وارد شده" : `جان ${player.lives} · امتیاز ${player.answerScore} · دور ${player.roundScore}`}</span>
        </div>
      `).join("")}
    </div>
  `;
}

function renderHome() {
  roomBadge.classList.add("hidden");
  screen.innerHTML = `
    <section class="card">
      <h2>ورود به بازی</h2>
      <p class="muted">هر کس خواست وارد می‌شود. بازی با حداقل ۳ نفر شروع می‌شود. پیش‌فرض ۵ دور است.</p>
      <label>نام شما</label>
      <input id="nameInput" value="${state.name}" placeholder="مثلاً سارا" />
      <div class="actions" style="margin-top:14px">
        <button class="btn-primary" id="createBtn">ساخت بازی</button>
        <button class="btn-secondary" id="joinFocusBtn">ورود با کد</button>
      </div>
    </section>
    <section class="card">
      <h3>ساخت اتاق</h3>
      <p class="muted">تعداد بازیکن از قبل تعیین نمی‌شود. تا وقتی ثبت چالش شروع نشده، دوستان می‌توانند وارد شوند.</p>
      <label>تعداد دور</label>
      <select id="rounds">
        <option value="3">۳ دور کوتاه</option>
        <option value="5" selected>۵ دور پیشنهادی</option>
        <option value="7">۷ دور طولانی</option>
      </select>
    </section>
    <section class="card">
      <h3>ورود به اتاق</h3>
      <label>کد اتاق</label>
      <input id="codeInput" maxlength="4" placeholder="مثلاً K7P2" />
      <button class="btn-teal" id="joinBtn" style="width:100%;margin-top:12px">ورود</button>
    </section>
    ${localMode ? `
      <section class="card">
        <h3>حالت آزمایشی محلی</h3>
        <p class="muted">برای تست بدون تلگرام، یک بازی ۳ نفره ساخته می‌شود و چالش‌ها خودکار پر می‌شوند.</p>
        <button class="btn-secondary" id="demoBtn" style="width:100%">شروع بازی آزمایشی</button>
      </section>
    ` : ""}
  `;

  document.getElementById("createBtn").onclick = () => {
    saveName();
    send({
      type: "create",
      rounds: Number(document.getElementById("rounds").value),
    });
  };
  document.getElementById("joinBtn").onclick = () => {
    saveName();
    send({ type: "join", code: document.getElementById("codeInput").value.trim().toUpperCase() });
  };
  document.getElementById("joinFocusBtn").onclick = () => document.getElementById("codeInput").focus();
  const demoBtn = document.getElementById("demoBtn");
  if (demoBtn) demoBtn.onclick = startDemo;
}

function saveName() {
  const input = document.getElementById("nameInput");
  state.name = (input?.value || state.name || "بازیکن").trim();
  localStorage.setItem("ef_name", state.name);
}

async function startDemo() {
  saveName();
  state.demoPlayers = [
    { id: state.playerId, name: state.name || "بازیکن ۱" },
    { id: `${state.playerId}-b`, name: "بازیکن ۲" },
    { id: `${state.playerId}-c`, name: "بازیکن ۳" },
  ];
  state.demoSeat = state.demoPlayers[0].id;
  send({ type: "create", rounds: 3, name: state.demoPlayers[0].name });
}

function sendAs(player, payload) {
  state.ws.send(JSON.stringify({
    ...payload,
    playerId: player.id,
    name: player.name,
    code: payload.code || state.roomCode,
  }));
}

const DEMO_CHALLENGES = {
  0: ["بخند", "بپر"],
  1: ["بچرخ", "بگو"],
  2: ["بشین", "بخون"],
};

function autoFillDemo(game) {
  if (!state.demoPlayers.length || state.demoBusy || !game) return;

  if (game.phase === "lobby" && game.players.length === 3) {
    state.demoBusy = true;
    sendAs(state.demoPlayers[0], { type: "begin_challenges" });
    setTimeout(() => {
      state.demoBusy = false;
      autoFillDemo(state.game);
    }, 300);
    return;
  }

  if (game.phase === "challenges") {
    const pending = state.demoPlayers
      .map((player, index) => ({ player, index }))
      .filter(({ player }) => {
        const info = game.players.find((item) => item.id === player.id);
        return info && (info.submittedCount < game.requiredChallenges || info.needsChallengeReplace > 0);
      });
    if (!pending.length) return;
    state.demoBusy = true;
    for (const { player, index } of pending) {
      const info = game.players.find((item) => item.id === player.id);
      const needed = info.submittedCount === 0 ? game.requiredChallenges : info.needsChallengeReplace;
      const pool = DEMO_CHALLENGES[index] || ["بخند", "بپر"];
      const challenges = Array.from({ length: needed }, (_, i) => `${pool[i % pool.length]}${info.needsChallengeReplace ? " نو" : ""}`);
      sendAs(player, { type: "submit_challenges", challenges });
    }
    setTimeout(() => {
      state.demoBusy = false;
      autoFillDemo(state.game);
    }, 400);
    return;
  }

  if (game.phase === "review" && game.ownerId === state.demoPlayers[0].id) {
    state.demoBusy = true;
    sendAs(state.demoPlayers[0], { type: "start_game" });
    setTimeout(() => {
      state.demoBusy = false;
      autoFillDemo(state.game);
    }, 300);
  }
}

function renderLobby(game) {
  const isOwner = viewerIsOwner(game);
  const missing = Math.max(0, 3 - game.players.length);
  screen.innerHTML = `
    ${demoBar()}
    <section class="card">
      <h2>اتاق ${game.code}</h2>
      <p class="muted">${game.players.length} بازیکن · ${game.rounds} دور · جان اولیه ${game.initialLives}</p>
      <p>کد اتاق را برای بقیه بفرستید: <strong>${game.code}</strong></p>
      ${missing > 0
        ? `<p class="muted">هنوز ${missing} بازیکن دیگر لازم است. هر کس خواست تا قبل از شروع وارد شود.</p>`
        : `<p class="muted">حداقل ۳ نفر آمده‌اند. هر کس خواست هنوز می‌تواند وارد شود. وقتی آماده بودید ثبت چالش را شروع کنید.</p>`}
      <button class="btn-teal" id="shareRoomBtn" style="width:100%;margin-top:12px">فرستادن لینک اتاق در تلگرام</button>
      <h3 class="lobby-players-title">افراد داخل اتاق</h3>
      ${playerList(game, { lobby: true })}
      <div class="actions" style="margin-top:14px">
        ${isOwner
          ? (missing > 0
            ? `<p class="muted">برای شروع حداقل ۳ بازیکن لازم است.</p>`
            : `<button class="btn-primary" id="beginBtn">شروع ثبت چالش</button>`)
          : `<p class="muted">منتظر سازنده بمانید.</p>`}
        <button class="btn-secondary" id="leaveBtn">خروج</button>
      </div>
    </section>
  `;
  const beginBtn = document.getElementById("beginBtn");
  if (beginBtn) beginBtn.onclick = () => send({ type: "begin_challenges" });
  document.getElementById("shareRoomBtn").onclick = () => shareRoom(game.code);
  document.getElementById("leaveBtn").onclick = leaveRoom;
}

function renderChallenges(game) {
  const you = game.you;
  const needed = you.submittedChallenges.length === 0 ? game.requiredChallenges : you.needsChallengeReplace;
  screen.innerHTML = `
    ${demoBar()}
    <section class="card">
      <h2>ثبت چالش</h2>
      ${you.needsChallengeReplace > 0 ? `<p class="alert-banner">چالش شما حذف شد. باید دوباره چالش بدهید.</p>` : ""}
      <p class="muted">هر نفر ${game.requiredChallenges} چالش می‌نویسد. چالش باید حداقل ۲ حرف باشد و داخل گروه قابل انجام باشد.</p>
      ${needed > 0 ? Array.from({ length: needed }, (_, i) => `
        <label>چالش ${i + 1}</label>
        <textarea class="challenge-input" placeholder="مثلاً با صدای بلند یک شعر کودکانه بخوان"></textarea>
      `).join("") + `<button class="btn-primary" id="submitChallengesBtn" style="width:100%;margin-top:12px">ثبت چالش‌ها</button>`
      : `<p>چالش‌های شما ثبت شد. منتظر بقیه بمانید.</p>`}
    </section>
    <section class="card">${playerList(game)}</section>
  `;
  const btn = document.getElementById("submitChallengesBtn");
  if (btn) {
    btn.onclick = () => {
      const challenges = [...document.querySelectorAll(".challenge-input")].map((el) => el.value);
      send({ type: "submit_challenges", challenges });
    };
  }
}

function renderReview(game) {
  const isOwner = viewerIsOwner(game);
  screen.innerHTML = `
    ${demoBar()}
    <section class="card">
      <h2>بررسی چالش‌ها</h2>
      ${isOwner ? `
        <p class="muted">اگر چالشی نامناسب است حذف کنید تا نویسنده‌اش جایگزین بفرستد.</p>
        ${game.reviewChallenges.map((challenge) => `
          <div class="player">
            <span>${challenge.authorName}: ${challenge.text}</span>
            <button class="btn-bad" data-remove="${challenge.id}">حذف</button>
          </div>
        `).join("")}
        <button class="btn-primary" id="startGameBtn" style="width:100%;margin-top:12px">شروع بازی</button>
      ` : `<p class="muted">سازنده در حال بررسی چالش‌هاست.</p>`}
    </section>
  `;
  document.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.onclick = () => send({ type: "remove_challenge", challengeId: btn.dataset.remove });
  });
  const startBtn = document.getElementById("startGameBtn");
  if (startBtn) startBtn.onclick = () => send({ type: "start_game" });
}

function renderGame(game) {
  const youId = currentYouId();
  const turn = game.currentTurn;
  let body = "";

  if (game.phase === "answering" && turn) {
    const yours = turn.playerId === youId;
    body = `
      <section class="card letter-box">
        <p class="muted">دور ${game.currentRound} · نوبت ${turn.playerName}</p>
        <div class="letter">${turn.letter}</div>
        <h2>${turn.category}</h2>
        <div class="timer">${remainingSeconds()} ثانیه</div>
        ${yours ? `
          <input id="answerInput" placeholder="پاسخ خود را بنویسید" />
          <button class="btn-primary" id="answerBtn" style="width:100%;margin-top:12px">ثبت پاسخ</button>
        ` : `<p class="muted">منتظر پاسخ ${turn.playerName} بمانید.</p>`}
      </section>
    `;
  } else if ((game.phase === "voting_answer" || game.phase === "voting_challenge") && game.vote) {
    const payload = game.vote.payload || {};
    body = `
      <section class="card">
        <h2>${game.vote.kind === "answer" ? "رأی به پاسخ" : "رأی به چالش"}</h2>
        <p>${game.vote.subjectName}</p>
        <p class="muted">${payload.answer || payload.text || ""}</p>
        ${mediaPreview(payload.media)}
        <div class="timer">${remainingSeconds()} ثانیه ${game.vote.extended ? "· تمدید" : ""}</div>
        ${game.you?.canVote ? `
          <div class="vote-row">
            <button class="btn-good" id="voteYes">${game.vote.kind === "answer" ? "تأیید" : "دوست داشتم"}</button>
            <button class="btn-bad" id="voteNo">${game.vote.kind === "answer" ? "رد" : "دوست نداشتم"}</button>
          </div>
        ` : `<p class="muted">${game.you?.hasVoted ? "رأی شما ثبت شد." : "شما در این رأی شرکت نمی‌کنید."}</p>`}
      </section>
    `;
  } else if (game.phase === "challenge_perform" && game.challengeAction) {
    const yours = game.challengeAction.playerId === youId;
    body = `
      <section class="card">
        <h2>چالش ${game.challengeAction.playerName}</h2>
        <p>${game.challengeAction.text}</p>
        <div class="timer">${remainingSeconds()} ثانیه</div>
        ${mediaPreview(game.challengeAction.media)}
        ${yours ? `
          <label>متن چالش</label>
          <textarea id="challengeText" placeholder="اگر چالش متنی است اینجا بنویسید"></textarea>
          <button class="btn-teal" id="sendTextBtn" style="width:100%;margin-top:12px">ارسال متن</button>
          <button class="btn-secondary" id="sendTelegramBtn" style="width:100%;margin-top:10px">ارسال عکس یا صدا در تلگرام</button>
          <p class="muted">فایل روی سرور بازی ذخیره نمی‌شود و روی سرورهای تلگرام می‌ماند.</p>
          <button class="btn-primary" id="doneBtn" style="width:100%;margin-top:10px">چالش را انجام دادم</button>
        ` : `<p class="muted">منتظر ارسال چالش بمانید. اگر عکس یا صدا باشد، از تلگرام دیده می‌شود.</p>`}
      </section>
    `;
  } else if (game.phase === "revival_choice" && game.revival) {
    const yours = game.revival.playerId === youId;
    body = `
      <section class="card">
        <h2>پیشنهاد احیا</h2>
        <p>${game.revival.playerName} جانش تمام شد.</p>
        <div class="timer">${remainingSeconds()} ثانیه</div>
        ${yours ? `
          <div class="actions">
            <button class="btn-primary" id="reviveYes">دو چالش برای احیا</button>
            <button class="btn-secondary" id="reviveNo">صرف نظر</button>
          </div>
        ` : `<p class="muted">منتظر تصمیم بازیکن حذف‌شده بمانید.</p>`}
      </section>
    `;
  }

  screen.innerHTML = `
    ${demoBar()}
    ${body}
    <section class="card">
      <h3>جدول</h3>
      <p class="muted">مخزن چالش: ${game.challengePoolCount}</p>
      ${playerList(game)}
    </section>
    <section class="card log">${game.log.map((item) => `<div>${item.text}</div>`).join("")}</section>
  `;

  const answerBtn = document.getElementById("answerBtn");
  if (answerBtn) {
    answerBtn.onclick = () => send({ type: "answer", text: document.getElementById("answerInput").value });
  }
  const voteYes = document.getElementById("voteYes");
  const voteNo = document.getElementById("voteNo");
  if (voteYes) voteYes.onclick = () => send({ type: "vote", approve: true });
  if (voteNo) voteNo.onclick = () => send({ type: "vote", approve: false });
  const sendTextBtn = document.getElementById("sendTextBtn");
  if (sendTextBtn) sendTextBtn.onclick = () => sendChallengeText();
  const sendTelegramBtn = document.getElementById("sendTelegramBtn");
  if (sendTelegramBtn) sendTelegramBtn.onclick = () => openTelegramChallengeSend();
  const viewMediaBtn = document.getElementById("viewMediaBtn");
  if (viewMediaBtn) {
    const media = game.challengeAction?.media || game.vote?.payload?.media;
    viewMediaBtn.onclick = () => openTelegramMedia(media?.viewUrl);
  }
  const doneBtn = document.getElementById("doneBtn");
  if (doneBtn) doneBtn.onclick = () => send({ type: "challenge_done" });
  const reviveYes = document.getElementById("reviveYes");
  const reviveNo = document.getElementById("reviveNo");
  if (reviveYes) reviveYes.onclick = () => send({ type: "revive_choice", accept: true });
  if (reviveNo) reviveNo.onclick = () => send({ type: "revive_choice", accept: false });
}

function renderFinished(game) {
  screen.innerHTML = `
    ${demoBar()}
    <section class="card">
      <h2>پایان بازی</h2>
      <p>برنده: ${game.winners.map((player) => player.name).join("، ")}</p>
      ${game.ranking.map((player, index) => `
        <div class="player">
          <strong>${index + 1}. ${player.name}</strong>
          <span>${player.finalScore} امتیاز · ${player.lives} جان</span>
        </div>
      `).join("")}
      <button class="btn-secondary" id="leaveBtn" style="width:100%;margin-top:12px">بازگشت</button>
    </section>
  `;
  document.getElementById("leaveBtn").onclick = leaveRoom;
}

function demoBar() {
  if (!state.demoPlayers.length) return "";
  return `
    <div class="demo-bar">
      ${state.demoPlayers.map((player) => `
        <button class="${state.demoSeat === player.id ? "btn-primary" : "btn-secondary"}" data-seat="${player.id}">${player.name}</button>
      `).join("")}
    </div>
  `;
}

function bindDemoBar() {
  document.querySelectorAll("[data-seat]").forEach((btn) => {
    btn.onclick = () => {
      state.demoSeat = btn.dataset.seat;
      send({ type: "sync" });
    };
  });
}

function leaveRoom() {
  send({ type: "leave" });
  state.roomCode = "";
  state.game = null;
  state.demoPlayers = [];
  state.demoSeat = null;
  state.demoBusy = false;
  localStorage.removeItem("ef_room");
  render();
}

function render() {
  const game = state.game;
  if (!game) {
    renderHome();
    return;
  }
  roomBadge.textContent = `اتاق ${game.code}`;
  roomBadge.classList.remove("hidden");
  if (game.phase === "lobby") renderLobby(game);
  else if (game.phase === "challenges") renderChallenges(game);
  else if (game.phase === "review") renderReview(game);
  else if (game.phase === "finished") renderFinished(game);
  else renderGame(game);
  bindDemoBar();
}

setInterval(() => {
  if (state.game?.deadline && !["lobby", "challenges", "review", "finished"].includes(state.game.phase)) {
    const timer = document.querySelector(".timer");
    if (timer) timer.childNodes[0].textContent = `${remainingSeconds()} ثانیه `;
  }
}, 250);

loadConfig();
connect();
render();
