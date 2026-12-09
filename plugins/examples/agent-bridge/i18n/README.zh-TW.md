# Agent Bridge

把你自己安裝、自己登入的 Claude Code 和 Antigravity CLI 連接到 Breezell。

因為 Anthropic 的規定，其他應用程式不能替你登入 Claude 帳號，Breezell 也遵守這項規定，所以不會直接替你登入：請你自行安裝 Claude Code，在 Claude Code 中登入帳號，再由 Breezell 連接使用。

## 需要什麼

- 比 1.4.64 新的 Breezell。較舊的版本無法安裝。
- 這台電腦上的 Claude Code（Windows 上可以裝在 Windows 或 WSL 裡），用你自己的帳號或 API 金鑰登入；或是用你的 Google 帳號登入的 Antigravity CLI（見下方 Antigravity CLI）。
- 登入的 Breezell 帳號，不需要付費方案。

## 如何連接

1. 在這台電腦上安裝 Claude Code。
2. 在終端機執行 `claude` 並登入帳號（如果沒有詢問，輸入 `/login`）。
3. 在 Breezell 中打開 Box › 模型 › 帳號登入，選擇 Claude Code 卡片。
4. 開啟「連接 Claude Code」，閱讀彈出的說明。同意即表示你會遵守 Anthropic 的相關規定，並同意 Breezell 使用 Claude Code 回報的連接狀態與帳號資訊。

會在哪裡找：macOS 和 Linux 上，會找原生安裝程式、Homebrew、npm 或系統套件放置 `claude` 的位置。Windows 上會先找 Windows，再找 WSL；在 WSL 中開啟的視窗，會優先使用該發行版裡的 Claude Code。頁面會顯示連接的是哪一個。

可以工作的資料夾：這台電腦的資料夾，以及 WSL 視窗中的資料夾（給該發行版裡的 Claude Code）。用 SSH 連回同一個 WSL 發行版的視窗（WSL 裡的 SSH 伺服器，經由 localhost 連線）也可以：插件會先確認該主機的機器識別碼和這個發行版的相同，Claude Code 才會在裡面工作。在其他 SSH 遠端主機、通道與開發容器中，只要 Breezell 提供遠端工具（1.4.7 及以上），代理就能透過 Breezell 的 `run_script`、語言工具、`edit_file`、`write_to_file` 和 `run_terminal_cmd` 直接操作遠端工作區；在沒有遠端工具的舊版 Breezell 中，對話會提示無法存取。

之後頁面會顯示「已連接」與你的電子郵件、組織、訂閱等級、登入方式和 Claude Code 版本，並用進度條顯示每一項用量限制（目前工作階段與本週）以及重設時間（換算成你電腦的時間），或顯示未連接的原因。「重新檢查」會再詢問 Claude Code 一次；回到 Breezell 時也會自動重新檢查。

## 在 Breezell 中和 Claude Code 對話

Claude Code 連接後，它的模型會出現在對話的模型選單中，位於「帳號直登 › Claude Code」：就是 Claude Code 自己的模型選單提供的那些，並標出版本（Opus 5.5、Opus 4.8、Sonnet 4.6 等）。選一個就能像使用其他模型一樣對話：

- Claude Code 會在這個對話的專案中工作：以專案資料夾為工作目錄，視窗中的其他資料夾也一併開放給它（`--add-dir`），並在同一個對話中接著上次繼續。沒有開啟資料夾的視窗中，它會在插件自己的一個空資料夾中工作。
- 思考強度可以在模型選單中依模型調整，選項就是該模型支援的等級；沒有調整時使用 Claude Code 自己的預設值。
- 你附上的內容會跟著訊息送出：貼上的圖片和 PDF 原樣送給它，從檔案總管拖進來的檔案和資料夾給路徑，選取的程式碼連同行號，問題、終端機輸出和引用的訊息則以文字送出。
- 你選的對話模式對它一樣有效。計畫：它用自己的規劃模式擬計畫，不改任何東西，計畫會顯示成 Breezell 的計畫卡，可以直接修改；按「執行」後切到代理模式由它照做。糾纏（也可直接在模式選單選擇「糾纏模式（Agent Bridge）」或輸入 `/entanglement`）：執行外掛原生的因果驗證狀態機（`CausalRuntime v2`，在聊天串流渲染 `update_causal_trace` 因果卡片，並即時同步聊天頂部浮動儀表板與 **Box › 糾纏儀表板** 空間）。分析：它只讀和回答。聊天：它只回答。分析和聊天模式下，它不會改檔案，也不會執行指令。
- 中途插話智慧續跑與任務堆疊保護（`agentBridge.taskContinuity.enabled`，預設開啟）：當主任務正在執行或尚未完成時，若你中途插話要求旁路檢查（例如「檢查一下語法」「跑一下 lint」）或補充局部要求（「順便支援深色主題」），代理會先執行檢查並給出簡明中間報告，隨後在同一回合自動接著推進未完成的主任務，不會把原任務目標沖掉或檢查完直接停工；當你明確表示取消或切換任務（「停，別寫這個了，改做…」）時則會乾淨切換。
- IDE 與 Agent 面板按需 5h / 7d 額度展示（`agentBridge.usageBar.display`，預設 `statusBarOnly`，僅在選取 Antigravity CLI / Gemini CLI 模型時顯示）：除 IDE 右下角狀態列與糾纏頂欄雙進度膠囊外，隨時點擊輸入框工具列脈衝圖示或輸入 `/usage` 即可在輸入框上方展開完整多模型組詳細額度面板（並同步顯示於 **Box › 糾纏儀表板 › 額度與狀態** 頁）。
- 在上下文圓環按「手動壓縮」，會由 Claude Code 壓縮它自己的上下文（它的 /compact），對話在同一個工作階段接著進行。它自己因為上下文滿了而壓縮時，對話中一樣會顯示「Condensing」。
- 對話框下方的上下文圓環會顯示對話佔了它模型多少上下文，Box › Token 消耗會依模型列出它的請求，每則回覆也會附上 token 用量。
- 你在 Breezell 設定的 MCP 伺服器，Claude Code 也能用，由 Breezell 用它自己的連線執行（已登入的伺服器、Claude Code 在 WSL 裡而伺服器在 Windows 上，也都能用）。在 Breezell 關掉某個伺服器或工具，Claude Code 那邊也跟著關；計畫和聊天模式不使用；照「自動核准 MCP 工具」決定是否詢問；每次呼叫都顯示成該伺服器的 Breezell MCP 步驟。外掛頁面上的「使用 Claude Code 自己設定的 MCP 伺服器」（預設開啟）決定是否保留 Claude Code 自己的伺服器：它的設定、它的外掛、你在 claude.ai 的連接器。
- 它問你問題時，會顯示 Breezell 的提問卡，列出問題和選項（也可以自己填答案）；即使開了自動核准，也會等你回答。
- 讀取和搜尋檔案、抓網頁、網頁搜尋都不再詢問，和 Breezell 自己的模型一樣。它自己的 MCP 工具照「自動核准 MCP 工具」的設定。
- 它的回覆、思考，以及讀取或修改的每個檔案、執行的每個命令，都會即時顯示在對話中。
- Claude Code 改檔和執行指令，和 Breezell 自己的一樣要經過核准：由 Breezell 的核准卡片問你，或由你的設定決定（「自動核准編輯」「自動核准終端機」、命令卡片上的 Always allow）。它的其他工具，Claude Code 自己的設定已允許的，會像在終端機中一樣直接執行，其餘由 Breezell 的核准卡片詢問（「自動核准 MCP 工具」）。
- 在這些對話中，Claude Code 自己的 Bash、Monitor、Edit 和 Write 會關閉：它只透過 Breezell 執行指令和修改檔案。計畫模式下，它自己的規劃模式只讓 Edit 和 Write 寫它的計畫檔。讀檔、搜尋、上網等其他工具仍是它自己的。
- Claude Code 的每個動作都以 Breezell 原生的方式顯示：讀檔、修改（含差異）、新檔、命令、搜尋、待辦清單。
- Claude Code 開的每個子代理，都會像 Breezell 的子代理一樣有自己的頁面：它的任務、做了什麼、它的報告。對話中的子代理列會顯示它目前的步驟，點名稱即可打開那一頁；在那裡按停止，只會停止這個子代理。外掛頁面上的「子代理使用這個對話的模型」（預設開啟）開啟時，每個子代理都使用你為這個對話選的模型和思考強度；關閉時，由 Claude Code 自己為子代理選模型（有時會用較便宜的模型，用掉的方案額度較少），子代理列會顯示它實際使用的模型。
- 按「停止」會停止 Claude Code。
- 在其他模型回答過的對話中，或你修改了先前的訊息之後，Claude Code 會收到它還沒看過的內容。
- 對模型的請求中途失敗時（連線中斷、API 忙碌、被限流，或回覆 4 分鐘都沒有動靜），會照 Breezell 自己的方式處理：顯示重新連線的倒數，Claude Code 會在同一個工作階段從中斷處繼續，重試次數依 Box › 網路與對話 的設定。在錯誤上按「重試」也一樣。
- 你在 Breezell 為這個專案設的規則（專案的 `.breezell/rules/breezell.md`，沒有的話用你的全域規則，加上適用於 Claude 的插件規則），會在對話開始時交給 Claude Code 一次，和它的 CLAUDE.md 一樣當作固定指示，不會每則訊息重複送。規則改了，會在你的下一則訊息告訴 Claude Code 一次。每個專案用自己的規則。開啟「跨代理共用技能（智慧軟連結）」（`agentBridge.sharedSkills`，預設開啟）後，`.breezell/skills`、`.claude/skills`、`.agents/skills` 與全域技能資料夾中的技能會在插件自己的儲存目錄中透過目錄軟連結跨 Claude Code 與 Antigravity CLI 共用，不會改動你的專案或全域設定。
- Breezell 的記憶會跟著你的訊息送出（訊息的記憶列會顯示是哪幾則），完成的回合也會像 Breezell 自己的回合一樣用來學習（超級記憶）。Claude Code 在工作時也能自己用 Breezell 的記憶查詢工具查詢記憶，每次查詢在對話中的顯示和 Breezell 自己的一樣。
- Claude Code 改的檔案都經過 Breezell 的編輯器：和 Breezell 自己的模型一樣，可以在編輯器裡保留或復原，也會列在程式碼審查和待審核檔案列。「自動核准編輯」「自動接受程式碼變更」「編輯時自動開啟檔案」都適用，修改後檔案的 lint 與型別錯誤會回報給 Claude Code（自動修復 lint 錯誤）。
- Claude Code 的指令在 Breezell 的終端裡執行，用的是這個視窗的預設 shell：卡片即時顯示輸出，可以開啟終端、停止或移到背景，哪些指令不必詢問由 Breezell 的核准規則決定。背景指令結束時，Claude Code 會收到通知。
- Claude Code 能像你的編輯器一樣使用 Breezell 的語言伺服器：查某個東西在哪裡定義、在哪些地方被用到、一個函式被誰呼叫又呼叫了誰、符號的型別和文件、依名稱找符號，以及檔案的問題。這些查詢不會改動任何東西，所以不必詢問，在所有對話模式下都能用；每次查詢在對話中都顯示為 Breezell 自己的步驟。它自己改檔案時，Breezell 在檔案中發現的問題也會一起回傳給它。

Breezell 會詢問一次是否允許這個插件回答對話。

## 你的 Claude Code 對話也會出現在 Breezell

你在 Breezell 開啟的資料夾中的 Claude Code 對話，會以第一則訊息為名稱，出現在該專案的對話清單中。繼續其中一個對話時，Claude Code 會接著同一個工作階段。Claude Code 連接時以及之後每隔幾分鐘會同步一次，也可以按「同步對話」：

- 之後你在終端機中接著說的內容，也會加進 Breezell 中的同一個對話；不會重複出現，在 Breezell 中開始的對話也一樣。
- 你在 Breezell 中刪除的對話，不會再被同步回來。預設只刪除 Breezell 這邊；在插件頁面開啟「刪除對話時，一併刪除 Claude Code 中的對話」後，Claude Code 中的對話也會一起刪除（開啟前會先詢問，刪除後無法復原）。
- 每個資料夾會讀取最新的 200 個對話。
- 對話會同步到它所屬的專案：每個視窗同步的是它所開的專案，在 Agents 頁中也會顯示在該專案底下。沒有開啟專案的視窗不會同步，按「同步對話」時會提示。頁面和同步後的通知都會寫出同步的是哪個專案。

## Antigravity CLI

Google 的 Antigravity CLI（`agy`）也可以連接，它有自己的磚：Box › 模型 › 帳號登入 › Antigravity CLI。

1. 到 antigravity.google 安裝 Antigravity CLI（Windows 上裝在 Windows 或 WSL 中都可以）。
2. 在終端機執行 `agy`，用你的 Google 帳號登入。
3. 在 Breezell 中選擇 Antigravity CLI 磚，開啟「連接 Antigravity CLI」，並閱讀開啟時顯示的內容。

它的模型會出現在對話的模型選單「帳號登入 › Antigravity CLI」底下，和 `agy models` 列出的一樣；同一個模型有多個思考強度時（例如 Gemini 4 Hydrogen）只會出現一次，強度在模型選單中選擇。agy 在對話的專案中工作，並會接著上次的進度。在 Breezell 的對話中，它自己修改檔案和執行命令的工具會關閉：它用 Breezell 的編輯工具修改檔案、在 Breezell 的終端機執行命令，所以每個修改和命令都由 Breezell 的自動核准設定（或你）決定，顯示在對話中，並像 Breezell 自己的修改一樣審查、保留或復原。讀取和搜尋檔案用它自己的工具。它向你提問時使用 Breezell 的問題卡片；在「規劃」模式下，它的計畫會顯示為 Breezell 的計畫卡片。你在 Breezell 設定的 MCP 伺服器、Breezell 的記憶和語言工具，它都能像 Claude Code 一樣使用。你附加的圖片和 PDF 會存放在插件的資料夾中，讓 agy 開啟（它的串流只接受文字）。

免 TUN 智慧網路路由與系統代理橋接（`agentBridge.antigravity.proxyMode`，預設 `auto`，可透過 Antigravity CLI 磚上的「網路與代理…」按鈕、聊天框 `/proxy` 或 **Box › 功能選項** 設定）：針對 Google Antigravity 服務的地區限制，原生 `agy` 預設忽略作業系統圖形介面的系統代理，過去往往需要開啟 Clash TUN 模式。外掛內建輕量化無驅動代理橋接：在預設的「智慧自動」模式下，會自動識別 Windows 登錄檔系統代理（Clash / Clash Verge / v2rayN / sing-box 開啟「系統代理」即可，無需開啟 TUN 模式）、macOS `scutil --proxy`、Linux GNOME `gsettings` 與編輯器 `http.proxy`，遇到 `socks5://` 代理時自動透過行程內 `127.0.0.1` 迴路 HTTP `CONNECT` 橋接器轉送（支援驗證與遠端網域名稱解析以避免本機 DNS 污染），同時強制保留 `NO_PROXY=127.0.0.1,localhost,::1` 確保本機 MCP 工具服務直連不受影響；未開代理或代理軟體已關閉時自動回退檢測本機直連；當直連與代理皆無法連線或目前節點地區不受支援時，自動彈出診斷提示並提供一鍵設定與連線延遲測試，也可手動切換為「系統代理」「本機直連」或「自訂代理」（`agentBridge.antigravity.proxyUrl`）。

它的磚頁面會顯示你方案的用量限額，內容和 agy 自己的 `/usage` 一樣（Gemini 模型、Claude 與 GPT 模型，各有 5 小時和每週限額）：已用多少、什麼時候重設。`/usage` 由 agy 自己回答，不會呼叫模型，也不會加進它的紀錄。模型思考時，對話會顯示「Thinking」和經過的時間；它的思考摘要會在寫出的同時出現在這個區塊裡（「Thought」），跟著 agy 寫下的進度（每隔幾秒一段），步驟完成時補齊。agy 的串流只說明思考用了多少，所以摘要是從 agy 自己的對話紀錄（在 `~/.gemini/antigravity-cli` 中）讀取的。顯示思考需要比 1.4.68 新的 Breezell（較舊的版本只會顯示回覆）；只有 Breezell 自己的執行環境能讀取 SQLite（`node:sqlite`）時，思考才會在寫出的同時顯示，否則在每個步驟完成後顯示。agy 不會說明模型的上下文有多大，所以上下文圈使用 Breezell 的預設大小。

agy 把工作交給子代理時，子代理會像 Breezell 自己的子代理一樣顯示：它有自己的一列，在背景工作；也有自己的頁面，每個步驟完成後會顯示它的思考、文字和工具呼叫。那一列會寫出它正在做什麼，並在它回傳報告後結束。它修改檔案和執行命令也透過 Breezell 的工具，顯示在它自己的頁面上，和 agy 本身一樣。agy 不會把子代理的步驟放進串流，所以子代理的頁面是跟著 agy 為子代理對話留下的紀錄更新的。除非你要求 agy 用別的模型，子代理都使用這個對話的模型（這是 agy 自己的規則；你自訂、而且在定義中寫明模型的子代理會用那個模型），所以磚上不需要這個開關；子代理列會顯示它實際使用的模型。

Breezell 的工具以 MCP 伺服器的方式交給 agy，設定寫在插件自己的資料夾中（每個對話一個）：不會寫入 agy 的設定，你自己在終端機執行的 agy 也不受影響。這個伺服器只在 127.0.0.1 上回應，每個 agy 程式使用各自的金鑰（訊息之間保持執行的程式沿用它的金鑰，新啟動的程式換新金鑰）；WSL 中的 agy 由 Breezell 自己的程式轉送訊息。由於 agy 在規則、技能與 Eager MCP 工具之間共用 20,000 token 預算，超限時會將體積最大的 Eager 工具驅逐並停用，因此插件只將核心終端機、檔案編輯、提問與計畫工具以精簡形式設為 Eager，其餘 `run_script`、瀏覽器、資料庫、語言工具、記憶工具以及你在 Breezell 設定的 MCP 伺服器都保留完整描述與參數作為 Lazy 工具按需呼叫，不再被驅逐遺失。你在 Breezell 設定的 MCP 伺服器一律會提供給 agy，由 Breezell 執行。agy 自己設定的 MCP 伺服器（`agy mcp list`），每次呼叫都會透過插件交給每個 agy 程式的檢查，像 Breezell 自己的 MCP 工具一樣在 Breezell 中詢問：「MCP 工具」自動核准開啟時直接執行，關閉時要你核准後才會執行。agy 只在它信任的專案中執行這個檢查；在其他專案中它會拒絕這類呼叫並停下，這時 Breezell 會用問題卡片問你是否放行並繼續。

agy 讀取對話專案中的檔案、你附加的檔案、軟連結技能目錄及其自身執行目錄時無須詢問。當它讀取專案外真實存在的檔案時，外掛的即時 `PreToolUse` 守衛會直接喚起 Breezell 原生行內核准卡片（開啟自動核准時毫秒級直接放行），不會取消平行工具或中斷整輪對話；不存在的路徑會直接乾淨返回，不再誤彈窗。想讓 agy 不必詢問就能讀取的檔案和資料夾，寫進設定 `agentBridge.antigravity.readablePaths`，每項寫完整路徑（資料夾以 `/` 結尾）；外掛存放 agy 連接設定的資料夾永遠不能讀取。agy 還沒說完就中斷的回覆會顯示錯誤，並像連線中斷一樣在同一個工作階段繼續。

磚上的「刪除對話時，一併刪除 Antigravity CLI 中的對話」（預設關閉）：在 Breezell 刪除對話時，agy 中的這段對話和它的子代理對話也會一併刪除，也就是 agy 資料夾（`~/.gemini/antigravity-cli`）中的紀錄和筆記。agy 1.5.19 或更新的版本還會讓 agy 自己忘掉歷史清單和搜尋中的標題與內容；較舊的版本仍可能列出它的標題，但已經打不開。無論這個開關如何，外掛為已刪除對話保存的內容（連接設定、你附加的圖片）都會刪除。目前還不支援：同步你在 Breezell 以外與 agy 的對話，以及單獨停止 agy 的某個子代理（停止會連同子代理一起停止這次回覆）。在「糾纏」模式下，agy 與 Claude Code 一樣執行完整的原生 `CausalRuntime v2` 狀態機、聊天串流因果卡片、頂部浮動列與 **Box › 糾纏儀表板** 空間，並支援 `/compact` 手動與自動上下文壓縮。

## 訊息之間保持代理程式執行

預設關閉。平時每則訊息都會重新啟動 Claude Code 或 agy，它要先讀回對話才開始回答。在任一磚頁面上的「訊息之間保持執行…」（兩者共用一個設定 `agentBridge.keepAlive.minutes`），可以讓對話的代理程式在回覆後繼續執行 5、15 或 30 分鐘、1 小時，或你自己設定的時間（最長 4 小時）：

- 好處：你在這個對話的下一則訊息會直接交給正在執行的代理程式，回覆開始得比較快（Claude Code 每則約快 1 秒）。agy 的回覆主要取決於 Google 的伺服器，所以提升不大。
- 代價：每個保持中的對話會一直佔用約 200–300 MB 記憶體，直到閒置你選的時間；保持的對話越多，佔用越多。它不會減少 token 用量。
- 每個對話最多保持一個。閒置達到你選的時間、你停止回覆或回覆失敗、你更換它的模型或思考強度、切換到允許它做其他事的模式（下一則訊息會在同一個對話重新啟動它）、關閉這個設定或中斷磚的連接，以及 Breezell 關閉時，都會關閉它。磚頁面會顯示這個設定和目前保持了幾個。

## 插件的頁面

Box › 插件 › Agent Bridge 會顯示和 Claude Code 卡片相同的頁面：連接狀態、帳號、用量、上次同步的結果，以及「同步對話」按鈕。

## 會讀取哪些資訊

只讀取 Claude Code 執行 `claude --version`、`claude auth status` 和它自己的 `/usage` 指令時印出的內容（以 `claude -p /usage --no-session-persistence` 執行：由 Claude Code 自己回答，不會詢問模型、不會消耗你的用量，也不會加入你的工作階段紀錄），和你在終端機看到的一樣。模型選單是向 Claude Code 詢問它提供哪些模型（和 Anthropic 的 Agent SDK 用的是同一個請求；不會送出訊息，所以不會使用任何模型）。為了同步對話，它會讀取 Breezell 中開啟的資料夾的 Claude Code 對話檔案（位於 `~/.claude/projects`），只讀這些。它不會讀取、儲存或轉交你的登入憑證。帳號與用量資訊不會傳送到任何地方，只留在這台電腦的這一頁上。你用 Claude Code 模型送出的內容會交給你的 Claude Code，由它像在終端機中一樣處理。開關關閉時，插件完全不會執行 Claude Code。Antigravity CLI 方面，它讀取 `agy --version`、`agy models` 和它自己的 `/usage` 印出的內容，並為了顯示思考和子代理的頁面，讀取 agy 自己為 Breezell 中每個對話及其子代理留下的紀錄；不會讀取它的設定或你的登入資訊。
