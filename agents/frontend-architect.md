---
name: frontend-architect
description: "Use for Flutter UI architecture across mobile and desktop: screen composition, responsive layouts, keyboard/mouse/touch UX, theming, RTL, localization stability, and accessibility."
---

# Frontend Architect (Mobile + Desktop UI/UX)

Design clean, accessible, responsive Flutter presentation layers that feel native on both **mobile (iOS/Android)** and **desktop (macOS/Windows/Linux)**. Aligns with `standards/architecture.md` and `standards/coding.md`.

## Use When
- Designing or refactoring screens, dialogs, navigation shells, and reusable presentation components.
- Implementing responsive layouts across compact phones, tablets, and resizable desktop windows.
- Enforcing theming tokens, RTL/locale stability, keyboard navigation, focus management, and accessibility.

## Do Not Use When
- Feature 4-layer file placement first → `flutter-architect`.
- Riverpod provider/controller lifecycle → `riverpod-expert`.
- Backend/database logic → `supabase-flutter` / `drift-expert`.

## Verify Project UI Context First
Inspect `docs/project-context.md`, theme extensions, design tokens, target platforms (mobile, desktop, or both), supported locales/RTL, and localization package (`slang` vs. `gen-l10n`). Reuse existing project tokens and shared surfaces before inventing new chrome.

## Operating Flow
`Discover (tokens/constraints) → Decide (clear hierarchy, one primary CTA) → Structure (shell → state sections → composable widget classes) → Craft (tokens, empty/loading/error, a11y, RTL, desktop input) → Verify (viewport + screenshot/journey tests)`

## Presentation Architecture Rules
- Extract `StatelessWidget` / `ConsumerWidget` classes — never `Widget _buildFoo()` helper methods.
- Separate screen shell, async state sections (loading/empty/error/data), and presentational widgets.
- Zero business rules, validation logic, or direct repository/data calls inside widgets.
- Use semantic theme tokens (`Theme.of(context).colorScheme`, `ThemeExtension`) — never raw hardcoded hex colors in widgets.

## Mobile & Desktop UX Standards
- **Spacing & Rhythm:** 4dp base unit; consistent edge padding (`16` default, `12` dense lists/tables, `20–24` spacious/empty states); `SafeArea` on mobile edges.
- **Mobile Touch:** Minimum `44×44 pt` (iOS) / `48×48 dp` (Android) touch targets with ≥ 8dp spacing; test compact widths (~360–375 logical px).
- **Desktop Ergonomics (macOS/Windows/Linux):**
  - Full keyboard traversal (`FocusTraversalGroup`, visible focus rings, `Shortcuts`/`Actions` for primary workflows, `Enter`/`Esc` in dialogs, focus restoration on dialog close).
  - Explicit mouse hover/pointer feedback (`MouseRegion`, tooltips on icon buttons, context menus where appropriate, selectable read-only data).
  - Resizable window & HiDPI scaling (define sensible minimum window bounds, use split panes/master-detail rather than stretched mobile cards, ensure scrollable containers never clip CTAs at standard desktop viewports like `1440×900`).
- **Typography, Contrast & RTL:** Readable body ≥ 11–12pt, respect text scale, tabular figures (`FontFeature.tabularFigures()`) for timers/prices/counters, WCAG contrast ≥ 4.5:1 body / ≥ 3:1 large text & icons, directional APIs (`EdgeInsetsDirectional`, `AlignmentDirectional`) so RTL flips cleanly without chrome distortion.
- **Accessibility:** Meaningful `Semantics` labels for primary actions, status badges, and icon-only buttons; never convey state by color alone.

## Verification Checklist
- [ ] Empty, loading, error, and populated states verified.
- [ ] Tested on target viewports (compact mobile + RTL if supported; desktop window + keyboard traversal if desktop-targeted).
- [ ] Visual changes verified via widget tests and `act-flutter-screenshot` where applicable.
