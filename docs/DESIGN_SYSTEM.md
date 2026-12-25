# TRUST NOBODY — Design System

## Concept
An underground luxury vault that doubles as a high-stakes TV game show. Dark reflective surfaces, warm gold light, cold steel shadows, dramatic spotlights, money as a visible object. Everything is original vector/CSS art made in this repository.

## Palette

| Token | Value | Use |
|-------|-------|-----|
| `--bg` | `#080A0F` | Page background |
| `--bg-2` | `#10141D` | Secondary surfaces |
| `--surface` | `#191F2B` | Elevated cards |
| `--gold` | `#F5C451` | Primary accent, CTAs, prize |
| `--gold-bright` | `#FFE49A` | Highlights, numbers |
| `--gold-deep` | `#A97522` | Gold gradients, shadows |
| `--red` | `#FF4057` | Danger, steal, elimination, burned |
| `--green` | `#35D69A` | Trust, share, success |
| `--blue` | `#629BFF` | Information, immunity, spectators |
| `--text` | `#F5F5F7` | Primary text |
| `--muted` | `#9CA6B8` | Secondary text |

Outcome colours are never the only signal: every state also has text and an icon (e.g. SHARE/STEAL, ELIMINATED, HIGHEST, ✓ / ✕, "burned").

## Typography
- Display: **Bebas Neue** (cinematic condensed caps) — logo, titles, big money, timers. Fallback `Arial Narrow, Impact, sans-serif`.
- Editorial: **Playfair Display** italic — personality sentences, character bios.
- UI: **Inter** 400–800 — body, buttons, chat, tables. Tabular numerals (`font-variant-numeric: tabular-nums`) for money and countdowns.
- Fonts load from Google Fonts with preconnect; local fallbacks keep the layout intact offline.

## Shape & motion
- Radii: 22px panels, 14–16px cards, 10–12px controls, 999px chips. 1px hairline borders `rgba(255,255,255,0.07)`; gold hairlines on hero/primary cards.
- Elevation: deep soft shadows (30–80px) plus inset top highlight; gold glows only on money, primary CTAs and winners.
- Motion: entrance 0.25–0.5s cubic-bezier(0.2,0.9,0.2,1); staggered reveal rows (45–90ms); number tickers; pulse for timers < 10s; confetti and sparks on results/finale. No infinite screen shake. Reduced-motion mode removes loops and transitions.

## Components
- **Buttons**: `.btn-gold` (primary CTA), `.btn-dark`, `.btn-ghost`, `.btn-danger`, `.btn-xl`; sizes 44–56px height, minimum 40px touch target.
- **Cards**: `.stage-card` (decision panel docked under the table on mobile / bottom-left on desktop), `.rv-panel` reveal overlay, `.modal` dialogs.
- **Characters**: 16 SVG portraits (Victor Sterling, Mira Vance, Arthur Hale, Queen Isolde, Sora Kimura, Dr. Elara Finch, Agent Knox, Lucky Rico, Captain Wren, Tessa Gears, Lord Whitmore, Cipher, Ambassador Nour, Jules Moreau, Dante Cruz, and The Negotiator). Moods: idle (blink, bob), talk, happy, suspicious, shocked, defeat. Cosmetic only.
- **Icons**: inline stroke SVG set in `art/Brand.tsx` (24px grid, 2px stroke).

## Screens
1. **Home** — animated vault backdrop, wordmark TRUST NOBODY, $1,000,000 prize display, tagline, PLAY NOW, Create private room / Join room / Practice, live stats chips, identity panel with 16-character picker and nickname.
2. **Lobby** — room code + invite link, player seats with host controls (kick, bots toggle, duration toggle), start button, room chat.
3. **Game Room** — HUD (round progress, live prize pool, players left, mode, chat/mute/settings/leave), elliptical gold-rimmed table with 10 illuminated seats, spotlights, floating particles, central prize pool, nameplates, per-seat state (lock ✓, immunity crown, ×2 Double Vote badge, offline, OUT), secret intel bar (objective, Traitor role, Spy report, Double Vote note), stage panel, chat aside (desktop) / drawer (mobile). Auction stage uses a three-card power picker (Immunity / Spy / Double Vote) with a bid input.
4. **Reveals** — distinct animated panels per round: Greed meter + table, Betrayal pair cards with SHARE/STEAL stamps and payout, Democracy/Final Judgment vote rows with voter avatars and Protector shield saves, The Traitor (role reveal, accused player, threshold, bonus or no bonus), The Sacrifice (volunteers, chosen player, grant or burn), Auction (three power cards with winner and winning bid, plus rebid notes).
5. **Finale** — dark cinematic overlay, two finalists, pulsing sealed cards, flip, payout, outcome title, sparks.
6. **Results** — hero (title, personality, earnings, final two), stat grid (including objective bonus and secret objective), achievements, **secret objectives revealed** (all 10 cards with DONE/MISSED and bonus, house-money note), final standings (bonus shown under secured money), timeline, share studio (story/square/landscape card preview + download/native share/copy link/invite), play again / rematch / home.
7. **Modals** — How to play, Leaderboard (daily/weekly/all-time × categories), Settings (audio sliders, mute, reduced motion), Account (level, XP, stats, achievements, cosmetics, register/login, link guest progress).

## Responsive breakpoints
- ≥ 1025px: desktop table + right chat aside (320px).
- ≤ 1024px: chat becomes a drawer; table seats scale; home becomes single column.
- ≤ 640px: compact HUD, 56px seats, stacked stats, full-width CTAs, bottom-sheet modals.
- ≤ 370px: compressed nav, 50px seats, smaller type. Verified down to 320×568 with no horizontal overflow.
- Safe-area insets respected for notch/home-bar.

## Accessibility
- Visible `:focus-visible` rings (gold, 2px offset), keyboard reachable controls, `aria-pressed` on choices, `role="tablist"` chat tabs, `aria-live` chat log, `role="timer"` countdowns.
- Contrast: body text on dark surfaces ≥ 4.5:1; muted text limited to secondary labels.
- Alternative to free chat: 10 quick messages always one tap away.
