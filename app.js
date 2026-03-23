import i18n from "i18n";
import path from "path";
import express from "express";
import session from "express-session";
import fetch from "node-fetch";
import dotenv from "dotenv";
import db from "./database.js";
import { channelSettings } from "./store.js";
import { client } from "./bot.js";

dotenv.config();

const app = express();

// ===== i18n 設定 =====
i18n.configure({
  locales: ["en", "zh"],
  directory: path.join(process.cwd(), "locales"),
  defaultLocale: "en",
  queryParameter: "lang",
  autoReload: true,
  updateFiles: false,
  objectNotation: true
});

app.use(i18n.init);

app.set("view engine", "ejs");
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: "linguage-secret",
  resave: false,
  saveUninitialized: false,
}));

// ===== LOGIN =====

app.get("/login", (req, res) => {
  const redirect = `https://id.twitch.tv/oauth2/authorize
    ?client_id=${process.env.TWITCH_CLIENT_ID}
    &redirect_uri=${process.env.BASE_URL}/auth/callback
    &response_type=code
    &scope=user:read:email&force_verify=true`
    .replace(/\s/g, "");

  res.redirect(redirect);
});

// ===== CALLBACK =====

app.get("/auth/callback", async (req, res) => {
  try {
    const code = req.query.code;

    const tokenRes = await fetch("https://id.twitch.tv/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.TWITCH_CLIENT_ID,
        client_secret: process.env.TWITCH_CLIENT_SECRET,
        code,
        grant_type: "authorization_code",
        redirect_uri: `${process.env.BASE_URL}/auth/callback`,
      }),
    });

    const tokenData = await tokenRes.json();

    const userRes = await fetch("https://api.twitch.tv/helix/users", {
      headers: {
        "Client-ID": process.env.TWITCH_CLIENT_ID,
        "Authorization": `Bearer ${tokenData.access_token}`,
      },
    });

    const userData = await userRes.json();
    const user = userData.data[0];

    req.session.user = user;

    // 寫入 users 表
    await db.execute(`
      INSERT INTO users (twitch_id, login, display_name, access_token, refresh_token)
      VALUES (?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        login = VALUES(login),
        display_name = VALUES(display_name),
        access_token = VALUES(access_token),
        refresh_token = VALUES(refresh_token)
    `, [
      user.id,
      user.login,
      user.display_name,
      tokenData.access_token,
      tokenData.refresh_token || ""
    ]);

    // 如果 settings 還沒有資料 → 建立預設
    const [existing] = await db.execute(
      "SELECT login FROM settings WHERE login = ?",
      [user.login]
    );

    if (existing.length === 0) {
      await db.execute(`
        INSERT INTO settings
        (login, source_langs, target_lang, mention, show_tag, enabled)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [
        user.login,
        JSON.stringify(["en", "de", "fr", "it", "ja"]),
        "zh",
        1,
        1,
        1
      ]);
    }

    // 加入頻道
    if (!client.getChannels().includes(`#${user.login}`)) {
      console.log("Joining channel:", user.login);
      await client.join(user.login);
    }

    res.redirect("/");
  } catch (err) {
    console.error("OAuth error:", err);
    res.send("Login failed");
  }
});

// ===== DASHBOARD =====

app.get("/", async (req, res) => {
  if (!req.session.user) return res.redirect("/login");

  const user = req.session.user;

  const [rows] = await db.execute(
    "SELECT * FROM settings WHERE login = ?",
    [user.login]
  );

  const settings = rows[0];

  res.render("dashboard", {
  user,
  settings: {
    sourceLangs: JSON.parse(settings.source_langs),
    targetLang: settings.target_lang,
    mention: !!settings.mention,
    showTag: !!settings.show_tag,
    enabled: !!settings.enabled
  },
  __: res.__,         // 🔥 傳給 EJS
  currentLocale: req.getLocale()
});
});

// ===== SAVE SETTINGS =====

app.post("/settings", async (req, res) => {
  const user = req.session.user;
  if (!user) return res.redirect("/login");

  let sources = req.body.sourceLangs;
  if (!sources) sources = [];
  if (!Array.isArray(sources)) sources = [sources];

  await db.execute(`
    UPDATE settings
    SET source_langs = ?, target_lang = ?, mention = ?, show_tag = ?, enabled = ?
    WHERE login = ?
  `, [
    JSON.stringify(sources),
    req.body.targetLang,
    req.body.mention === "on" ? 1 : 0,
    req.body.showTag === "on" ? 1 : 0,
    req.body.enabled === "on" ? 1 : 0,
    user.login
  ]);

  res.redirect("/");
});

// ===== 啟動時恢復頻道 =====

async function restoreChannels() {
  try {
    const [rows] = await db.execute(
      "SELECT * FROM settings WHERE enabled = 1"
    );

    for (const row of rows) {
      channelSettings.set(row.login, {
        sourceLangs: JSON.parse(row.source_langs),
        targetLang: row.target_lang,
        mention: !!row.mention,
        showTag: !!row.show_tag,
        enabled: !!row.enabled
      });

      console.log("Restoring channel:", row.login);

      if (!client.getChannels().includes(`#${row.login}`)) {
        await client.join(row.login);
      }
    }

    console.log("✅ Restore complete");
  } catch (err) {
    console.error("Restore error:", err);
  }
}

client.on("connected", async () => {
  console.log("Bot connected, restoring channels...");
  await restoreChannels();
});

app.listen(3000, () => {
  console.log("🧊 Linguage running on 3000");
});
