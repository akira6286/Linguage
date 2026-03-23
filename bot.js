import tmi from "tmi.js";
import fetch from "node-fetch";
import { franc } from "franc";
import * as OpenCC from "opencc-js";
import dotenv from "dotenv";
import { channelSettings } from "./store.js";

dotenv.config();
export let translationCount = 0;

/* ===== OpenCC 簡轉繁 ===== */
const converter = OpenCC.Converter({ from: "cn", to: "tw" });

const client = new tmi.Client({
  options: { debug: true },
  identity: {
    username: process.env.TWITCH_BOT_USER,
    password: process.env.TWITCH_BOT_OAUTH,
  },
  channels: [],
});

/* ===== 防洗版 ===== */
const recentMessages = new Map();
const userCooldown = new Map();

/* ===== 移除 Twitch Emote ===== */
function stripEmotes(message, emotes) {
  if (!emotes) return message;

  let ranges = [];
  for (const id in emotes) {
    for (const pos of emotes[id]) {
      const [start, end] = pos.split("-").map(Number);
      ranges.push([start, end]);
    }
  }

  ranges.sort((a, b) => b[0] - a[0]);

  for (const [start, end] of ranges) {
    message = message.slice(0, start) + message.slice(end + 1);
  }

  return message;
}

/* ===== 移除文字貼圖 ===== */
function removeTextEmotes(text) {
  const words = text.split(/\s+/);

  const filtered = words.filter(word => {
    const w = word.trim();
    if (!w) return false;

    if (/https?:\/\//i.test(w)) return false;
    if (/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(w)) return false;

    if (/^(peepo|monka|sadge|widepeepo|catjam|pog|omegalul)/i.test(w)) return false;

    if (w === w.toUpperCase() && w.length > 5) return false;

    return true;
  });

  return filtered.join(" ");
}

/* ===== 清理訊息 ===== */
function cleanMessage(message, emotes) {
  let text = stripEmotes(message, emotes);
  text = removeTextEmotes(text);
  text = text.replace(/https?:\/\/\S+/g, "");
  text = text.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "");
  return text.trim();
}

/* ===== 顏文字保護 ===== */
function protectEmoticons(text) {
  const list = ["owo","uwu","awa","OwO","UwU",">_<",":3",":D",":)",":(","xD","XD","QAQ","T_T","www","lol","LUL","KEKW"];

  const map = {};
  let i = 0;

  for (const emo of list) {
    if (text.includes(emo)) {
      const key = `__EMO_${i}__`;
      map[key] = emo;
      text = text.split(emo).join(key);
      i++;
    }
  }

  return { text, map };
}

function restoreEmoticons(text, map) {
  for (const key in map) {
    text = text.replace(new RegExp(key, "g"), map[key]);
  }
  return text;
}

/* ===== 語言偵測 ===== */
function detectLang(text) {
  const clean = text.trim();
  if (clean.length < 3) return null;

  const code = franc(clean, { minLength: 4 });

  if (!code || code === "und") return "en";

  const map = {
    deu: "de",
    fra: "fr",
    jpn: "ja",
    ita: "it",
    cmn: "zh",
    eng: "en"
  };

  return map[code] || "en";
}

/* ===== 翻譯 ===== */
async function translate(text, sourceLang) {
  try {
    const res = await fetch(process.env.TRANSLATE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        q: text,
        source: sourceLang,
        target: "zh",
        format: "text",
      }),
    });

    if (!res.ok) return null;

    const data = await res.json();
    return converter(data.translatedText).trim();

  } catch {
    return null;
  }
}

/* ===== 事件 ===== */

client.on("connected", (addr, port) => {
  console.log(`✅ Connected to ${addr}:${port}`);
});

client.on("message", async (channel, tags, message, self) => {
  if (self) return;

  const channelName = channel.replace("#", "");
  const settings = channelSettings.get(channelName);
  if (!settings?.enabled) return;

  /* ===== 清理 ===== */
  const text = cleanMessage(message, tags.emotes);
  if (!text || text.length < 3) return;

  /* ===== 防洗版 ===== */
  const now = Date.now();
  const user = tags.username;

  if (userCooldown.has(user) && now - userCooldown.get(user) < 3000) return;
  userCooldown.set(user, now);

  if (recentMessages.has(text) && now - recentMessages.get(text) < 10000) return;
  recentMessages.set(text, now);

  /* ===== 語言 ===== */
  const lang = detectLang(text);
  if (!lang || !settings.sourceLangs.includes(lang)) return;

  /* ===== 保護顏文字 ===== */
  const { text: safeText, map } = protectEmoticons(text);

  /* ===== 翻譯 ===== */
  const translatedRaw = await translate(safeText, lang);
  if (!translatedRaw) return;

  const translated = restoreEmoticons(translatedRaw, map);

  const prefix = settings.mention ? `@${tags.username} ` : "";
  const tag = settings.showTag ? `[${lang}→${settings.targetLang}] ` : "";

  await client.say(channel, `${prefix}${tag}${translated}`);
});

client.connect();
export { client };
