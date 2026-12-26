import crypto from "node:crypto";

export function validateInitData(initData, botToken) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const computed = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
  if (computed !== hash) return null;
  const userRaw = params.get("user");
  if (!userRaw) return null;
  try {
    return JSON.parse(userRaw);
  } catch {
    return null;
  }
}

export function parseInitData(initData, botToken) {
  const user = validateInitData(initData, botToken);
  if (!user) return null;
  const params = new URLSearchParams(initData);
  let chat = null;
  const chatRaw = params.get("chat");
  if (chatRaw) {
    try {
      chat = JSON.parse(chatRaw);
    } catch {
      chat = null;
    }
  }
  return { user, chat };
}

export function messageUrl(chat, messageId) {
  if (!chat || !messageId) return null;
  if (chat.username) return `https://t.me/${chat.username}/${messageId}`;
  const id = String(chat.id);
  if (id.startsWith("-100")) return `https://t.me/c/${id.slice(4)}/${messageId}`;
  return null;
}

export async function sendStoredChallengeMedia(bot, chatIds, media, caption) {
  if (!bot || !chatIds?.length || !media) return [];
  const sent = [];
  for (const chatId of chatIds) {
    try {
      let message;
      if (media.kind === "image") {
        message = await bot.api.sendPhoto(chatId, media.fileId, { caption });
      } else if (media.kind === "audio") {
        try {
          message = await bot.api.sendVoice(chatId, media.fileId, { caption });
        } catch {
          message = await bot.api.sendAudio(chatId, media.fileId, { caption });
        }
      } else if (media.kind === "text") {
        message = await bot.api.sendMessage(chatId, `${caption}\n${media.text}`);
      }
      if (message) sent.push(message);
    } catch (error) {
      console.error("Failed to send challenge media:", error.message);
    }
  }
  return sent;
}

export function extractIncomingMedia(message) {
  if (message.photo?.length) {
    const photo = message.photo[message.photo.length - 1];
    return { kind: "image", fileId: photo.file_id };
  }
  if (message.voice) return { kind: "audio", fileId: message.voice.file_id };
  if (message.audio) return { kind: "audio", fileId: message.audio.file_id };
  if (message.text && !message.text.startsWith("/")) {
    return { kind: "text", text: message.text.trim() };
  }
  return null;
}

export async function startTelegramBot({ token, webAppUrl, onChallengeMedia, onChallengeStart }) {
  if (!token || !webAppUrl) return null;
  const { Bot, InlineKeyboard } = await import("grammy");
  const bot = new Bot(token);
  const me = await bot.api.getMe();
  bot.botUsername = me.username;

  bot.command("start", async (ctx) => {
    const payload = String(ctx.match || "");
    if (payload.startsWith("challenge_")) {
      onChallengeStart?.({
        telegramId: ctx.from.id,
        code: payload.slice("challenge_".length),
      });
      await ctx.reply("عکس، صدا یا متن چالش را همین‌جا برای ربات بفرستید. فایل روی سرورهای تلگرام می‌ماند.");
      return;
    }
    const roomCode = payload.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const appUrl = roomCode.length === 4 ? `${webAppUrl.replace(/\/$/, "")}?room=${roomCode}` : webAppUrl;
    const keyboard = new InlineKeyboard().webApp(
      roomCode.length === 4 ? "ورود به اتاق" : "ورود به اسم‌وفامیل چالشی",
      appUrl,
    );
    await ctx.reply(
      roomCode.length === 4
        ? `برای ورود به اتاق ${roomCode} مینی‌اپ را باز کنید.`
        : "به اسم‌وفامیل چالشی خوش آمدید.\nبرای ساخت یا ورود به بازی، مینی‌اپ را باز کنید.",
      { reply_markup: keyboard },
    );
  });

  bot.command("newgame", async (ctx) => {
    const keyboard = new InlineKeyboard().webApp("ساخت بازی", webAppUrl);
    await ctx.reply("بازی جدید را از مینی‌اپ بسازید و کد اتاق را در گروه بفرستید.", {
      reply_markup: keyboard,
    });
  });

  bot.on("message", async (ctx) => {
    if (!onChallengeMedia || ctx.chat?.type !== "private") return;
    const media = extractIncomingMedia(ctx.message);
    if (!media) return;
    await onChallengeMedia({
      telegramId: ctx.from.id,
      media,
      reply: (text) => ctx.reply(text),
    });
  });

  bot.catch((error) => {
    console.error("Telegram bot error:", error);
  });

  await bot.start();
  console.log("Telegram bot started");
  return bot;
}
