# Beamdrop design system

Source of truth for tokens: `src/index.css` (CSS variables) and `tailwind.config.ts` (Tailwind names).
Never hard-code hex/rgb or Tailwind palette colours (`blue-500`, `green-500`, `purple-500`, `zinc-*`, …) in components. Use the tokens below.

## Character

A self-hosted file server for people who live in terminals. Precise, quiet, warm.
Think "machined instrument in a walnut case": dense data in mono, calm warm surfaces, one copper accent.
Not: glassmorphism, neon glows, purple gradients, gradient text, emoji, bouncy everything, "✨ AI" vibes.

## Colour

Warm "kiln" neutrals (hue 24–36) in both themes — that is the "pinch of brown". The brand is toasted copper.

| Token (Tailwind) | Use |
|---|---|
| `background` | app canvas |
| `card` | raised panels, inputs, table body |
| `sunken` | wells: code blocks, drop zones, track of progress bars |
| `muted` / `muted-foreground` | quiet fills / secondary text (meets 4.5:1 on background) |
| `accent` / `accent-foreground` | **hover and selected surfaces only** (shadcn semantics) — not a brand colour |
| `primary` / `primary-foreground` | copper. Primary buttons, active nav indicator, links, focus ring. Use sparingly: ≤1 primary button per view |
| `primary-soft` | tinted fill behind primary-coloured icons/badges, selected rows |
| `success` | online, completed, healthy (sage green) |
| `warning` | expiring, near-quota (amber) |
| `info` | neutral system info (slate) |
| `destructive` | delete, errors |
| `border` / `border-strong` | hairlines / input borders and emphasized dividers |
| `mesh-1…5` | ONLY inside `.mesh-gradient` hero surfaces |

Status colour always pairs with an icon or label — never colour alone.
Semantic tints: `bg-success/10 text-success border-success/25` (same pattern for warning/info/destructive).

## Type

| Role | Family | Tailwind |
|---|---|---|
| Display (page titles, hero, empty-state headlines) | Bricolage Grotesque | `font-display` (h1–h3 get it by default) |
| UI text | IBM Plex Sans | `font-sans` (body default) |
| Data: sizes, dates, paths, keys, code, timecodes | IBM Plex Mono | `font-mono` (tabular, slashed zero) |

Scale (15px UI base, 12px floor): `text-2xs 12` · `xs 13` · `sm 15` · `base 17` · `lg 19` · `xl 22` · `2xl 28` · `3xl 32` · `4xl 42` · `5xl 56`.
Nothing ships below 12px; `2xs` is only for kbd hints and counters. No arbitrary `text-[Npx]` sizes. The logo wordmark is pinned in px and never follows the scale.

Rules:
- Sentence case everywhere, including table headers and group labels. **No ALL-CAPS, no tracked micro-caps.** `.eyebrow` is a 13px medium sans label for table headers, field labels and menu groups only. It never sits above a heading, and headings use real heading styles.
- No decorative meta text: taglines such as "self-hosted file server" or "lan · s3 · links" in corners, footers or heroes.
- Mono is for data, not decoration. File *names*, prose, countdowns and loading messages are sans (use `tabular-nums` for numbers in prose).
- Page title: `text-2xl font-semibold` display. Section title: `text-base font-semibold` sans. Body: `text-sm`.
- Numbers that update (stats, sizes) are mono so they don't jitter.
- Max line length ~68ch for prose.

## Shape & depth

Radius (base 6px):
- `rounded-sm` 4px — badges, kbd, checkboxes
- `rounded-md` 6px — buttons, inputs, menu items, table row hovers
- `rounded-lg` 10px — cards, popovers, dropdowns, dialogs
- `rounded-xl` 14px — hero panels, sheets, the login mesh panel
- `rounded-full` — only avatars, status dots, switch thumbs

Why not 6px everywhere: a 6px card holding 6px buttons with 8px padding looks pinched; stepping the container up keeps corners concentric (outer = inner + padding-ish).

Shadows: `shadow-subtle` (resting controls), `shadow-medium` (cards on hover, popovers), `shadow-float` (dialogs, floating toolbars). Borders do most of the separation work; shadows stay faint.

## Spacing & layout

4px grid. Dense by default: table rows 40px, controls 36px (`h-9`), small 32px (`h-8`).
Page padding `px-6 py-6` (desktop) / `px-4 py-4` (mobile). Section gap `gap-6`. Card padding `p-5`.

## Motion

- Durations 150ms (hover/press), 250ms (enter), 400ms (page/hero). Easing `ease-smooth` = cubic-bezier(0.2,0.8,0.2,1).
- Enter animations: `animate-rise-in`, `animate-fade-in`, `animate-scale-in`. No infinite pulsing except the live status dot (`animate-pulse-dot`).
- Honour `prefers-reduced-motion` (global rule in index.css).
- No `hover:scale-*` on buttons. Press feedback is the built-in `active:translate-y-px`.

## Icons

- Navigation, primary actions, and anything the user hovers often: **Animate UI icons** from `@/components/animate-ui/icons/<name>`. They animate on hover:
  ```tsx
  import { AnimateIcon } from "@animate-ui/react/icons";
  import { Folder } from "@/components/animate-ui/icons/folder";
  // whole control triggers the icon animation:
  <AnimateIcon animateOnHover asChild><button …><Folder size={16} /> Files</button></AnimateIcon>
  // or standalone:
  <Folder animateOnHover size={16} />
  ```
  Installed: activity arrow-right check chevron-down chevron-right circle-alert circle-check clock cloud-upload copy download ellipsis-vertical external-link eye eye-off file file-text folder folder-open gauge house info key-round layers layout-dashboard link loader-circle lock log-out menu moon panel-left pencil plus refresh-cw rotate-ccw-key search settings share-2 shield-check star sun terminal trash-2 upload wifi x.
  Add more with: `bunx --bun shadcn@latest add https://animate-ui.com/r/icons-lucide-<name>.json` (list: https://animate-ui.com/r/registry.json).
- Dense/static spots (table cells, inline text): plain `lucide-react` at `size-4`, `strokeWidth={1.75}`.
- Icon tiles: `size-8 rounded-md bg-primary-soft text-primary grid place-items-center`.

## Components

- Primitives: `src/components/ui/*` (shadcn/Radix, restyled to these tokens).
- Watermelon UI (`src/components/watermelon/*`, from ui.watermelon.sh "-base" theme-ready variants):
  `switch-mode` (theme toggle), `copy-confirm` (copy link/key), `show-qr` (share QR), `floating-input` (login/share password),
  `continuous-tabs` (view switchers), `command-search` (⌘K search), `labeled-progress-indicator` (uploads),
  `shimmer-button` (single hero CTA only), `inline-toast` (inline confirmations), `split-button` (upload + more).
  Add more: `bunx --bun shadcn@latest add https://ui.watermelon.sh/r/<name>-base.json` (answer **No** to overwriting `utils.ts`).
  Restyle Watermelon internals to tokens if they hard-code colours.

## Brand surfaces

`.mesh-gradient` — grainy copper/sand/sage/slate aurora with SVG film grain. Used on the login hero panel and the public share page header. Float a few file-type glyph tiles over it at mixed depths (some blurred).
`.grain` — faint noise on any surface. `.dot-grid` — dotted backdrop for empty states.

## Accessibility

Visible focus ring on everything (`ring-ring`), 44px touch targets on touch screens (`pointer-coarse:` variant; built into `Button` sizes), labels on every input, `aria-label` on icon-only buttons, contrast ≥4.5:1 for text.

## UX patterns: progressive disclosure

Show the least UI that does the job; reveal the rest when the user reaches for it.

**One primary action per view.** A view has at most one `variant="default"` (copper) button. In the file browser it is a single "New" split button (Upload files · New folder · New file). Everything else is ghost/outline, or lives in a menu.

**Toolbars.** Left: title/breadcrumb. Right: search (⌘K), view switch, primary action, then one `ActionIcon.more` overflow menu for secondary actions (refresh, select all, settings for the view). No rows of icon buttons.

**Tables are the default for collections** (files in list mode, shares, API keys, webhooks, logs). Row anatomy:
- Clicking a row opens it (folder → navigate; item → detail side panel).
- Row actions are hidden until the row is hovered or focused (`opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch-visible`): at most 2 inline icon buttons for the most common actions (e.g. download, share) + an `ActionIcon.more` menu with everything else, destructive last and separated.
- Checkbox column appears on hover; once anything is selected a contextual bulk bar slides in (count + actions + clear). No bulk bar otherwise.

**Side panel (`Sheet`, right, `w-full sm:max-w-md`/`lg`) for inspecting** an existing item without losing the list: file details + preview, share link details (URL, QR, expiry, revoke), API key details, webhook details + recent deliveries. The panel header has the title, the item's 1–2 key actions and the close button; secondary actions go in its own `more` menu.

**Modal (`Dialog`) only for focused create/confirm flows:** create share link, create API key (show secret once), new folder, rename, move, upload queue. **`AlertDialog`** for every destructive confirmation.

**Universal icons.** Use `ActionIcon` / `PlaceIcon` from `src/components/icons/actions.tsx` — never pick an icon ad hoc for an action that already has one. Same verb → same icon → same label, everywhere (menus, row actions, panels, toasts).

**Labels.** Menu items: icon + sentence-case verb ("Download", "Copy link", "Move to…", "Delete"). Icon-only buttons always have `aria-label` and a tooltip.

**Keyboard.** ⌘K / Ctrl+K search, `/` focuses filter, Enter opens the focused row, Delete/Backspace on a focused row asks to delete, Esc closes panels/menus, `?` optional shortcut sheet.

**Empty / loading / error.** Skeleton rows while loading (no spinners for lists), `.dot-grid` empty state with one sentence and the view's primary action, inline error with retry.
