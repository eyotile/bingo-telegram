# Bingo Telegram bot + mini app

A live, multi-room bingo game that runs inside Telegram, with a fair, verifiable draw.

- **Telegram bot**: sign-up with phone number, invite links, balance, deposit and withdraw shortcuts,
  admin alerts with Approve / Reject buttons, broadcasts. English, Amharic and Afaan Oromo.
- **Mini app** (`web/`): lobby, cartela picking, live game with called-number audio (the five caller
  voices from the desktop app), results, wallet, bet history, invites, and the owner dashboard and staff panel at `/#/admin`.
- **Server** (`server/`): Node.js + Express + Socket.IO + PostgreSQL. The server runs every round, draws the
  numbers, checks every BINGO and moves all money through an append-only ledger.

## How a round works

1. **Cartela selection** (45 s by default). Players pick up to 4 of the 150 cartelas; the stake is
   taken immediately (bonus balance first, then main). Tapping again releases the cartela and refunds it.
2. If fewer than `min_players` players joined, the round is cancelled and **everyone is refunded**.
3. **Playing.** The server calls a ball every 4 s. Pot = cartelas × stake; the house keeps the room's
   commission (same commission modes and presets as the desktop app); the rest is the prize.
4. **Winning lines** are set per room: any row, column, diagonal, and optionally the four corners.
5. Every room is played by hand. Nothing is marked or claimed for the player: they tap the called numbers
   on their cartela to tick them and press **BINGO** when a line is complete. A claim counts only for
   numbers the player ticked that were really called. **The first valid BINGO wins**, however many balls ago
   the line was completed. It pauses the game and opens the room's **claim window** (Rooms → Claim window,
   2.5 s by default): anyone else who presses a valid BINGO before it closes **shares the prize equally**,
   so a phone on a slower network doesn't lose a tie. A BINGO without a complete ticked line
   **disqualifies** that cartela.
   Every call is stamped with the server time; the app measures its offset from the server clock and shows
   and announces each ball at the call time + 0.7 s, so fast and slow phones see it at the same moment.
   The number calls are downloaded when the player enters a room, so the voice never waits for a download.
6. If all 75 balls are called and nobody claims a BINGO, every stake is refunded.
7. If the server restarts mid-round, that round is cancelled and every stake is refunded on startup.

### Fairness (provably fair draw)

Before selection opens, the server picks a secret random seed and shows players `sha256(seed)`. The
75-ball order is derived from that seed (`server/game/fairness.js`), so it is fixed before anyone picks
a cartela. When the round ends the seed is published, and `GET /api/rounds/:id/verify` (and the
"Verify" link on the result screen) shows that the hash matches and the calls follow from the seed.
There are no fake players and no way for an admin to choose a winner.

## Money

- Amounts are stored as whole santim (1 Birr = 100). Every balance change writes a ledger row.
- **Deposits (Telebirr):** the player sends money to the house number shown in the app, then pastes the
  Telebirr SMS or transaction ID. An SMS-forwarder app on the house phone posts every incoming SMS to
  `/api/sms/incoming`. When the transaction ID matches, the deposit is approved automatically for the
  amount in the house's SMS. Otherwise admins get a Telegram alert to approve or reject it by hand.
- **Withdrawals:** Telebirr, CBE, Abyssinia or Awash. The amount is held when requested; admins send the
  money and press **Paid**, or **Reject** to return it. Rules (all editable): at least one deposit, at
  least 3 games played with real money, minimum and maximum amount, one pending request at a time.
  Bonus balance can be played but not withdrawn.
- **Invites:** each player has an invite link. When an invited friend's first deposit is approved, the
  inviter gets a bonus (10 Birr by default) in their bonus wallet.
- **Agents:** an admin can mark a player as an agent with a commission rate. Agents earn that percentage
  of the house commission from every game their referred players play.

## Owner dashboard and staff

Open `/#/admin`. Owners are the Telegram IDs in `ADMIN_TELEGRAM_IDS` (signed in automatically inside Telegram)
and anyone with `ADMIN_PASSWORD`. Inside Telegram, owners and staff get there from the mini app's
**Profile → 🛠 Owner dashboard** button (only they see it) or by sending `/admin` to the bot; **🎮 Game** goes back. Owners add staff in **Staff** by Telegram ID:

| Role | Can |
|---|---|
| owner | everything: reports, money check, live games, agents, staff, action log, settings, balance changes |
| manager | deposits and withdrawals, manual deposits, players (ban/unban), rooms, rounds, live games, broadcasts |
| cashier | approve or reject deposits and withdrawals, look up players; gets the payment alerts in Telegram |

The role is checked on every request, so removing or demoting someone takes effect at once.
Password sign-in locks for 15 minutes after 5 wrong passwords from one address (or 30 in total); signing in
from Telegram still works. Owners get a Telegram message for every password sign-in and every lockout.

- **Reports:** profit, fees, bets, prizes, agent commission, bonuses, deposits and withdrawals per day,
  week or month (Addis Ababa time), with charts and a table.
- **Money check:** works out the house result twice, from the cash side (deposits − withdrawals − player
  wallets − pending withdrawals) and from the games side (fees + stakes in play − commission − bonuses −
  adjustments). It also checks every wallet against its ledger. If the two don't agree, something is wrong.
- **Live games:** every room's current round, the called numbers and each cartela with its player,
  closest to winning first. It never shows upcoming numbers, not even to the owner.
- **Agents:** each agent's players, their bets and deposits, and the commission paid.
- **Action log:** every admin action (payments, balance changes, settings, staff), filterable by person and kind.

## Set up

### 1. Create the bot
1. In Telegram, open @BotFather → `/newbot` → copy the token.
2. `/setjoingroups` → Disable (the bot is for private chats).
3. Get your own Telegram user ID (for example from @userinfobot) for `ADMIN_TELEGRAM_IDS`.

### 2. Deploy on Render
1. Push this folder to a GitHub repository.
2. In Render: **New → Blueprint**, pick the repository. `render.yaml` creates the web service and the
   Postgres database, and generates the secrets.
3. Fill in `BOT_TOKEN`, `ADMIN_TELEGRAM_IDS`, `ADMIN_PASSWORD` (12+ characters, or leave it empty and sign in from Telegram), `BRAND_NAME`, and optionally
   `SUPPORT_USERNAME` and `CHANNEL_USERNAME`.
4. When it is live, the server sets the bot's webhook, commands and the **Play** menu button by itself
   (it uses the service URL Render provides). Open your bot and send `/start`.

`render.yaml` starts on Render's **free** plans, for testing. The free web service sleeps after 15 minutes
with no visitors (open rounds are refunded) and takes about a minute to wake on the next message or visit.
The free database is deleted after its trial period. Before taking real money, switch the web service to
`starter` and the database to `basic-256mb` in `render.yaml` and push. Always run a single instance.
Deploys are safe: only the process holding a database lock runs the rooms. A new instance waits until the old
one has refunded its open rounds and stopped, then takes over (a few seconds without games during a deploy).

### Open the game directly (Main Mini App)
In @BotFather: **/mybots → your bot → Bot Settings → Configure Mini App → Enable Mini App**, and give it the
service URL (`https://<your-service>/`). Telegram then shows an **Open** button on the bot's profile and in the
chat list, and links like `t.me/<bot>?startapp` open the game without the chat. Restart the service afterwards:
it reads this from Telegram when it connects, then sends invite links as `t.me/<bot>?startapp=<code>` so invited
friends land straight in the game. Without it, invite links keep using `?start=<code>`.

Telegram never opens a mini app by itself from a plain `t.me/<bot>` link or `@username`: those open the chat.
So share the `?startapp` link. For people who still land in the chat, the bot keeps it to a single step: the empty
chat's description says "press START, then PLAY", the chat's menu button is **▶️ PLAY**, and `/start` answers with
one message holding one Play button (no language picker or phone request in the chat; the mini app asks for both).

New players choose their language first (on the first screen of the mini app), then
share their phone number. Sharing a phone pays the **welcome bonus** (default 10 Birr, admin **Settings**) to the
bonus wallet once per account and once per phone number. Bonus money can be played but not withdrawn.

### 3. Configure deposits
1. Open `https://<your-service>/#/admin`, sign in with `ADMIN_PASSWORD` → **Settings**:
   set the deposit account (Telebirr name and number), minimums and bonuses.
2. On the Android phone that holds the house Telebirr SIM, install an SMS-forwarder app that can POST to
   a URL (for example "SMS Forwarder" / "SMS to URL"). Configure:
   - URL: `https://<your-service>/api/sms/incoming`, with the header `X-SMS-Secret: <SMS_WEBHOOK_SECRET>`.
     If the app can't set headers, `?secret=<SMS_WEBHOOK_SECRET>` on the URL also works.
   - Method POST, JSON body with the sender and text (fields `from`/`sender` and `text`/`message` are accepted)
   - Only forward messages from Telebirr (sender `127`). The server accepts only the senders listed in
     Settings (`127` by default; sender names made of letters are easy to fake, and an empty list accepts nothing).
3. Send a small real payment and check **Admin → Deposits → SMS inbox**. If the amount or transaction
   number wasn't recognised, adjust `smsAmountPattern` / `smsTxnPattern` in Settings to match Telebirr's
   exact wording. The default patterns were written without a real Telebirr SMS, so check them first.

**Who gets the money from an SMS.** A deposit is approved automatically only if the SMS was paid from a
number ending like the player's own phone (Telebirr prints the payer as `(2519****1234)`). Otherwise it waits
for a cashier with the reason, for example when someone else's transaction ID was entered. If a transaction ID
is submitted twice, the cashiers are warned. A family member paying for a player is approved by hand. Check
the payer pattern against a real SMS too; you can turn the check off in Settings (not recommended).
SMS deposits above 5,000 Birr, or above 20,000 Birr per player in 24 hours, also wait for a person
(both limits are in Settings).

**Approving by hand.** Approve credits what the SMS says was received, or, when no SMS arrived, what the
player entered, never more. Only the owner or a manager can type a larger amount in the dashboard, and the
Telegram alert buttons never credit more than the SMS proves. Staff can't approve their own deposits.

### 4. Rooms
Admin → **Rooms**: stake, winning lines, timers, minimum players, cartelas per player,
commission (preset / fixed % / auto-increase / custom ranges) and on/off. Changes apply from the next round.

## Run locally

```bash
# PostgreSQL running locally with a "bingo" database
cp .env.example .env
npm install
npm run build              # builds the mini app into web/dist
node --env-file=.env server/index.js
```

With `DEV_AUTH=true` you can open `http://localhost:3000/?dev=1001` in a normal browser to play as a test
player without Telegram (refused when `NODE_ENV=production`). To try it inside Telegram locally, expose
port 3000 over https with a tunnel and set `PUBLIC_URL`.

## Tests

```bash
createdb bingo_test        # once
npm test
```

59 tests cover the cartelas, winning patterns, the fair draw, Telegram login verification, full rounds in
both modes, disqualification, ties, agent commission, crash recovery, deposits with SMS matching,
withdrawals, the bot handlers, the HTTP API, live Socket.IO play, staff roles, the money check, deploy overlap, database outages, the admin lockout, rate limits, deposit
protection and that every error has a translation in all three languages. Each test checks that every wallet balance equals
the sum of its ledger rows.

## Before you launch

- **Licence:** running real-money bingo in Ethiopia requires a licence from the National Lottery
  Administration.
- Have a native speaker review the Amharic and Afaan Oromo texts (`server/bot/texts.js`, `web/src/i18n.js`).
- Confirm the Telebirr SMS patterns against a real received SMS (see above).
- Back up the database (Render Postgres has daily backups on paid plans).
