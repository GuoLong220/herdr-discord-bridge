# Discord Bridge for Herdr

[English](README.md) | 繁體中文

Discord Bridge 是 Herdr 桌面版的 mod。你的 coding agent 狀態一有變化，它就發訊息到 Discord 頻道。開啟遠端控制後，你也能直接在 Discord 回應 agent：按下它畫面上的選項，或傳一行文字給它。

免費、開源，不需要架伺服器，也不用開 tunnel。通知走 Discord Webhook 發送。遠端控制則是由 Discord Bot 從你的電腦主動連到 Discord Gateway，外部不需要連進你的電腦。

![Discord Bridge 設定畫面](preview.png)

## 目前狀態

目前是 beta 版：`1.0.0-beta.1`。

- 已在 macOS（Apple Silicon）上完整實測：真實的 Discord（Webhook 和 Bot，從手機操作）搭配 Claude Code agent，包含這台電腦和透過 herdr-core 連線的遠端機器。
- Windows 和 Linux 還沒測試。程式只用到 Herdr 的 API 和 `hc`，理論上可以運作，但尚未確認。
- 選項按鈕只測過 Claude Code 的提問。其他 agent 一樣會收到通知，停下來時也有「回覆…」按鈕；它們的選項選單要畫成帶有 `❯`、`›` 或 `▶` 游標的清單，才會變成按鈕，這部分未經驗證。
- 測試時沒有觸發過「錯誤」狀態。
- 只有在 Herdr 視窗開著的時候才會運作。

## 需要什麼

- Herdr 桌面版（`herdr-app`）。開發和測試用的版本是 herdr-app 0.1.20 和 herdr-core 0.1.23。
- 一個你有權限加 Webhook 的 Discord 伺服器；要遠端控制的話，還要能加 Bot。

## 安裝

在 Herdr 裡對你的 coding agent 說：

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: github.com/GuoLong220/herdr-discord-bridge
```

想手動安裝的話，把 mod 資料夾複製到 Herdr 的設定資料夾，再檢查一次：

```sh
git clone https://github.com/GuoLong220/herdr-discord-bridge
cp -R herdr-discord-bridge/mods/discord-bridge ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/discord-bridge
```

跟所有 Herdr mod 一樣，這是受信任的程式碼，沒有沙盒。安裝前請先看過原始碼。它會連到 `discord.com` 和 `gateway.discord.gg`，會執行 `hc`、`hostname`、`chmod`，以及系統開啟網址的指令。它只讀寫自己的資料夾。

## 打開設定

打開命令面板，選 **Discord Bridge**。或在 shell 執行：

```sh
herdr-app do mod.open --name discord-bridge
```

設定畫面預設是英文。在 **Language** 那一列選 **繁體中文**，設定畫面和發到 Discord 的訊息都會改成中文，標題也會變成「Discord 通知」。下面的步驟都用中文介面的名稱。

## 用 Webhook 設定通知

1. 在 Discord 打開 **伺服器設定** → **整合** → **Webhook** → **新 Webhook**。
2. 選好頻道，按 **複製 Webhook 網址**。
3. 回到 Herdr，把網址貼進 **Webhook** 欄位，按 **儲存**。
4. 按 **傳送測試**。頻道裡會出現一則「Herdr 測試訊息」。

在 **通知** 區塊，**通知的狀態** 可以開關各種狀態。按 **個別設定 ▸** 逐一設定，再點開某個狀態，就能挑選哪些正在執行的 agent 要通知。新的 agent 預設會通知。**子 Agent** 決定由其他 agent 啟動的 agent 要不要算進來。**隱私** 區塊的 **附上 Agent 說的內容** 會加上 agent 最新的一則訊息，預設關閉。

## 用 Bot 設定遠端控制

遠端控制預設關閉。開啟後，通知改由 Bot 發送，並附上按鈕。如果 Bot 發不出去，而你也存了 Webhook，通知會改走 Webhook，但沒有按鈕。設好 Bot 之後，Webhook 就不是必要的了。

1. 到 [Discord Developer Portal](https://discord.com/developers/applications)，按 **New Application**。
2. 打開 **Bot**，按 **Reset Token**，複製 token。不需要開任何 privileged intent。
3. 在 Discord 打開 **使用者設定** → **進階**，開啟 **開發者模式**。
4. 對要收通知的頻道按右鍵，複製頻道 ID。
5. 對你自己的名字按右鍵，複製使用者 ID。
6. 回到 Herdr，在 **遠端控制（Discord Bot）** 區塊貼上 token、頻道 ID 和你的使用者 ID。要讓多人操作，ID 之間用逗號分開。
7. 按 **儲存並檢查**。Bot 還沒加進伺服器時，檢查會說 Bot 看不到這個頻道，這是正常的。
8. 按 **邀請 Bot**。瀏覽器會打開 Discord 的授權頁，權限是 **View Channel**、**Send Messages** 和 **Embed Links**。選你的伺服器。
9. 再按一次 **儲存並檢查**。訊息會顯示「已儲存。Bot「<名稱>」可以看到 #<頻道>。」
10. 打開 **用 Discord 操作 Agent**。Bot 準備好後，會顯示「已連線：<名稱>。」

## 在手機上能做什麼

每則通知會寫出狀態、agent、專案和機器，下面的 embed 有 **專案**、**機器**、**分頁**、**終端** 欄位。狀態共六種：**需要你**、**錯誤**、**完成**、**工作中**、**閒置**、**已結束**。

開啟遠端控制後：

- **需要你**：Bot 讀取 agent 的畫面，每個選項各給一顆按鈕，例如 **Yes**、**No**。按下去，就等於在 agent 的終端選了那個選項。訊息會改寫成誰選了什麼，以及 agent 現在的狀態。
- **完成**、**閒置**、**錯誤**：有一顆 **回覆…** 按鈕，按了會跳出文字框。你打的內容會送給 agent，就像你在終端打字一樣。
- 沒有選項的提問：沒有按鈕，請回到電腦上回答。
- **工作中** 和 **已結束**：沒有按鈕。

每則訊息的按鈕只能用一次，而且只在 agent 還處於訊息所說的狀態時有效。之後這個 agent 有任何變化，舊按鈕就失效。

## 安全性

你從 Discord 送出的文字會直接打進 agent 的終端。被允許的使用者能讓 agent 做任何它做得到的事。在任何按鍵送進終端之前，Discord Bridge 會先確認 Discord 使用者 ID 在允許名單裡，也會確認終端和這一輪工作跟通知當時一樣；選項必須仍在回答同一次等待中的同一個問題，回覆只會送給已經停下來的 agent。任何一項不符，訊息會說明原因，agent 不會被動到。完整的檢查項目、儲存的資料和限制寫在 [SECURITY.md](SECURITY.md)（英文）。開啟遠端控制前請先讀過。

## 會傳什麼到 Discord

每則通知都會帶上：狀態、agent 的程式名稱、專案（Herdr 的 space 名稱）、機器名稱（這台電腦就是它的 hostname）、分頁名稱、終端的標題和位址，以及時間。開啟 **附上 Agent 說的內容** 時，還會加上 agent 最新的一則訊息。開啟遠端控制時，不管隱私設定如何，**需要你** 的通知都會附上 agent 畫面上的問題和選項。

Webhook 網址和 Bot token 只存在你的電腦，位置是 `~/.config/herdr-app/data/discord-bridge/config.json`，資料夾只有你能讀取。Bot 用 intents 0 連線，所以收不到伺服器裡的任何訊息。這個 mod 除了 Discord 之外不會傳資料到任何地方。

## 更新

用新版的 `mods/discord-bridge` 資料夾取代 `~/.config/herdr-app/mods/discord-bridge`。設定存在 `~/.config/herdr-app/data/discord-bridge/`，不受影響。

## 移除

1. 打開 **Discord Bridge**，關掉最上面的開關，讓它的背景視窗關閉。
2. 刪除 `~/.config/herdr-app/mods/discord-bridge`。
3. 刪除 `~/.config/herdr-app/data/discord-bridge`。這個資料夾存著你的 Webhook 網址和 Bot token。
4. 在 Discord 刪除 Webhook。如果建了 Bot，到 Developer Portal 刪除它的 application。

## 開發

測試和隱私掃描需要 Node.js 22 以上。

```sh
(cd mods/discord-bridge && node --test)
node scripts/scan.mjs
```

只要工作目錄或任何 commit 裡出現 Discord token、Webhook 網址、email、家目錄路徑或真實的 Discord ID，`scripts/scan.mjs` 就會失敗。

## 授權

[MIT](LICENSE)
