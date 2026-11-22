# myOfficeHRM — Design Token Hex Reference

<!--
status: generated — emitted by packages/theme/scripts/generate-theme-tokens.mjs
generated-from: packages/theme/colourmap.json (+ status tokens from index.css)
do-not-edit: regenerate via `pnpm generate:theme-tokens`
class: reference doc — NOT normative (spec 17 names schemes/roles only)
-->

Machine-readable palette values, emitted for humans. **Live source:**
`packages/theme/colourmap.json` — this document is a GENERATED artifact
(JSON → doc); if it and the JSON disagree, the JSON wins and the doc is
stale — regenerate, don't patch.

Pattern: MiDee named colour schemes. Each scheme = a 5-step accent scale
(10/30/50/70/90) **plus a neutral surface ramp**, in light (`lt`) and dark
(`dk`) variants; `dk` inverts so a semantic token means the same *role* in
both modes. Neutral ramps share one lightness ladder — only hue/chroma
shift per scheme, so contrast carries over by construction.

## Scheme: `default` — brand green (confirmed default)

Shares its family with the marketing site's editorial register. This is what the app ships as and what "reset to default" restores.

Accent:

| Step | `lt` | `dk` | Role |
|---|---|---|---|
| 10 | `#EBF5EF` | `#0C1814` | Tint fills (badges, icon tiles, selected-row bg) |
| 30 | `#BFE0D2` | `#21483F` | Mid accent — borders, dividers on tint, hover-on-tint |
| 50 | `#377B68` | `#8CCDB1` | **Base accent** — `--accent`, `--ring`, logo "HRM" |
| 70 | `#225A4B` | `#C1E3D4` | Hover/pressed (state = next step, never opacity) |
| 90 | `#163C35` | `#F4F8F2` | Dark anchor — `--primary` source, accent-foreground pairs |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F8FAF9` | `#101917` |
| `card` | `#FFFFFF` | `#1A2723` |
| `popover` | `#FFFFFF` | `#1A2723` |
| `surface-elevated` | `#FFFFFF` | `#22312C` |
| `muted` | `#EFF4F1` | `#1E2C27` |
| `secondary` | `#EFF4F1` | `#1E2C27` |
| `border` | `#DCE5E0` | `#32433D` |
| `input` | `#C7D3CD` | `#3B4E46` |
| `foreground` | `#26302C` | `#EDF4F0` |
| `muted-foreground` | `#5A6B64` | `#93A79E` |

## Scheme: `teal` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#EBFFFF` | `#002022` |
| 30 | `#BDE8E7` | `#003A3B` |
| 50 | `#007373` | `#3FA0A0` |
| 70 | `#003A3B` | `#BDE8E7` |
| 90 | `#002022` | `#EBFFFF` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F7FAFA` | `#0F1919` |
| `card` | `#FFFFFF` | `#182726` |
| `popover` | `#FFFFFF` | `#182726` |
| `surface-elevated` | `#FFFFFF` | `#213130` |
| `muted` | `#EEF4F4` | `#1D2B2A` |
| `secondary` | `#EEF4F4` | `#1D2B2A` |
| `border` | `#DBE5E4` | `#30423F` |
| `input` | `#C5D2D1` | `#3A4D4A` |
| `foreground` | `#25302F` | `#ECF4F3` |
| `muted-foreground` | `#586B68` | `#92A6A3` |

## Scheme: `cyan` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#E3F2F5` | `#002A3E` |
| 30 | `#BAE7F3` | `#00455A` |
| 50 | `#007086` | `#379EB5` |
| 70 | `#005368` | `#5BBED5` |
| 90 | `#002A3E` | `#DDF3F9` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F7FAFB` | `#0F191A` |
| `card` | `#FFFFFF` | `#172728` |
| `popover` | `#FFFFFF` | `#172728` |
| `surface-elevated` | `#FFFFFF` | `#203233` |
| `muted` | `#EEF3F4` | `#1C2B2C` |
| `secondary` | `#EEF3F4` | `#1C2B2C` |
| `border` | `#D9E4E5` | `#2E4344` |
| `input` | `#C2D2D4` | `#384E50` |
| `foreground` | `#242F31` | `#ECF4F5` |
| `muted-foreground` | `#58696B` | `#90A7A9` |

## Scheme: `steel` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#EAEFF6` | `#0F2041` |
| 30 | `#D2DFF5` | `#273A5D` |
| 50 | `#4E638A` | `#7990B9` |
| 70 | `#33476C` | `#97AFD9` |
| 90 | `#0F2041` | `#E8EFFA` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F8F9FB` | `#11141A` |
| `card` | `#FFFFFF` | `#1A1E29` |
| `popover` | `#FFFFFF` | `#1A1E29` |
| `surface-elevated` | `#FFFFFF` | `#232836` |
| `muted` | `#EFF2F6` | `#1F2430` |
| `secondary` | `#EFF2F6` | `#1F2430` |
| `border` | `#DFE3EA` | `#333C4F` |
| `input` | `#C8CEDA` | `#3D475C` |
| `foreground` | `#272B33` | `#EDF0F6` |
| `muted-foreground` | `#5D6473` | `#96A0B4` |

## Scheme: `blue` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#DBEAFE` | `#0B1B3D` |
| 30 | `#93C5FD` | `#1E3A8A` |
| 50 | `#1D4ED8` | `#60A5FA` |
| 70 | `#1E40AF` | `#93C5FD` |
| 90 | `#172554` | `#DBEAFE` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F8F9FC` | `#10131A` |
| `card` | `#FFFFFF` | `#181D29` |
| `popover` | `#FFFFFF` | `#181D29` |
| `surface-elevated` | `#FFFFFF` | `#212839` |
| `muted` | `#EFF1F7` | `#1D2330` |
| `secondary` | `#EFF1F7` | `#1D2330` |
| `border` | `#DEE2EB` | `#303A4E` |
| `input` | `#C6CCD9` | `#3A4659` |
| `foreground` | `#252A36` | `#ECF0F7` |
| `muted-foreground` | `#5B6272` | `#929CB0` |

## Scheme: `indigo` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#ECECFF` | `#24006B` |
| 30 | `#D8D7FF` | `#391E8B` |
| 50 | `#5E4EBC` | `#887CEF` |
| 70 | `#452F9B` | `#A59CFF` |
| 90 | `#24006B` | `#EBEBFF` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F9F9FC` | `#12111B` |
| `card` | `#FFFFFF` | `#1B1A29` |
| `popover` | `#FFFFFF` | `#1B1A29` |
| `surface-elevated` | `#FFFFFF` | `#262538` |
| `muted` | `#F0F0F7` | `#22202F` |
| `secondary` | `#F0F0F7` | `#22202F` |
| `border` | `#E1E0EC` | `#3A3751` |
| `input` | `#CAC8DC` | `#45415F` |
| `foreground` | `#2A2837` | `#EEEDF6` |
| `muted-foreground` | `#605D73` | `#9994AE` |

## Scheme: `violet` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#EDE9FE` | `#211452` |
| 30 | `#C4B5FD` | `#4C1D95` |
| 50 | `#6D28D9` | `#A78BFA` |
| 70 | `#5B21B6` | `#C4B5FD` |
| 90 | `#2E1065` | `#EDE9FE` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F9F8FB` | `#13121A` |
| `card` | `#FFFFFF` | `#1D1B28` |
| `popover` | `#FFFFFF` | `#1D1B28` |
| `surface-elevated` | `#FFFFFF` | `#282638` |
| `muted` | `#F1F0F6` | `#232130` |
| `secondary` | `#F1F0F6` | `#232130` |
| `border` | `#E2E0EA` | `#3B3850` |
| `input` | `#CCC9DB` | `#46435E` |
| `foreground` | `#2C2934` | `#EFEDF5` |
| `muted-foreground` | `#635F72` | `#9B96AD` |

## Scheme: `magenta` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#F8E7FF` | `#460069` |
| 30 | `#FAC7FF` | `#630089` |
| 50 | `#911BBA` | `#C156ED` |
| 70 | `#720099` | `#E277FF` |
| 90 | `#460069` | `#FDE4FF` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FBF8FC` | `#181118` |
| `card` | `#FFFFFF` | `#251A25` |
| `popover` | `#FFFFFF` | `#251A25` |
| `surface-elevated` | `#FFFFFF` | `#2F2530` |
| `muted` | `#F5F0F5` | `#2A2029` |
| `secondary` | `#F5F0F5` | `#2A2029` |
| `border` | `#E7E0E8` | `#473747` |
| `input` | `#D5C9D8` | `#534153` |
| `foreground` | `#2F2833` | `#F3EDF3` |
| `muted-foreground` | `#6A5F70` | `#AC9DAB` |

## Scheme: `plum` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#FFF2FD` | `#3E0019` |
| 30 | `#FFCBE0` | `#5E0031` |
| 50 | `#9F3867` | `#D26593` |
| 70 | `#5E0031` | `#FFCBE0` |
| 90 | `#3E0019` | `#FFF2FD` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FBF8FA` | `#181114` |
| `card` | `#FFFFFF` | `#261A1F` |
| `popover` | `#FFFFFF` | `#261A1F` |
| `surface-elevated` | `#FFFFFF` | `#30242A` |
| `muted` | `#F5F0F2` | `#2B2025` |
| `secondary` | `#F5F0F2` | `#2B2025` |
| `border` | `#E8E0E3` | `#483740` |
| `input` | `#D8C9CF` | `#55404A` |
| `foreground` | `#302A2D` | `#F4EDF0` |
| `muted-foreground` | `#6D5F65` | `#AD9DA5` |

## Scheme: `pink` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#FCE7F3` | `#3D0B21` |
| 30 | `#F9A8D4` | `#831843` |
| 50 | `#DB2777` | `#F472B6` |
| 70 | `#9D174D` | `#F9A8D4` |
| 90 | `#500724` | `#FCE7F3` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FBF8FA` | `#181114` |
| `card` | `#FFFFFF` | `#271A20` |
| `popover` | `#FFFFFF` | `#271A20` |
| `surface-elevated` | `#FFFFFF` | `#31242A` |
| `muted` | `#F5EFF3` | `#2C2026` |
| `secondary` | `#F5EFF3` | `#2C2026` |
| `border` | `#E9E0E5` | `#4C3641` |
| `input` | `#DAC9D1` | `#58424C` |
| `foreground` | `#302A2E` | `#F5EDF1` |
| `muted-foreground` | `#6D5F68` | `#B09DA8` |

## Scheme: `crimson` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#FFE7EA` | `#5A000B` |
| 30 | `#FFC7D0` | `#7C0023` |
| 50 | `#AF244A` | `#E45874` |
| 70 | `#8D0030` | `#FF7892` |
| 90 | `#5A000B` | `#FFE3E7` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FBF8F8` | `#181012` |
| `card` | `#FFFFFF` | `#271A1D` |
| `popover` | `#FFFFFF` | `#271A1D` |
| `surface-elevated` | `#FFFFFF` | `#312327` |
| `muted` | `#F6EFF1` | `#2C2023` |
| `secondary` | `#F6EFF1` | `#2C2023` |
| `border` | `#EAE0E2` | `#4B363B` |
| `input` | `#DBCACD` | `#574147` |
| `foreground` | `#31292B` | `#F5ECEE` |
| `muted-foreground` | `#6E5E62` | `#AF9CA1` |

## Scheme: `red` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#FFE5E4` | `#690000` |
| 30 | `#FFBFBE` | `#8D0000` |
| 50 | `#E5173F` | `#FC3851` |
| 70 | `#A00001` | `#FF5F6F` |
| 90 | `#690000` | `#FFE0DF` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FBF8F8` | `#181011` |
| `card` | `#FFFFFF` | `#271A1B` |
| `popover` | `#FFFFFF` | `#271A1B` |
| `surface-elevated` | `#FFFFFF` | `#312324` |
| `muted` | `#F6F0F0` | `#2C2021` |
| `secondary` | `#F6F0F0` | `#2C2021` |
| `border` | `#EBE1E1` | `#4B3637` |
| `input` | `#DBC9CA` | `#574041` |
| `foreground` | `#312A2B` | `#F5ECED` |
| `muted-foreground` | `#6D5E60` | `#AF9B9E` |

## Scheme: `ember` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#FFE9E0` | `#560000` |
| 30 | `#FFCEB1` | `#770000` |
| 50 | `#A93900` | `#DD6927` |
| 70 | `#881400` | `#FF884B` |
| 90 | `#560000` | `#FFE7D8` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FBF8F6` | `#181210` |
| `card` | `#FFFFFF` | `#281D19` |
| `popover` | `#FFFFFF` | `#281D19` |
| `surface-elevated` | `#FFFFFF` | `#322622` |
| `muted` | `#F6F0ED` | `#2D2320` |
| `secondary` | `#F6F0ED` | `#2D2320` |
| `border` | `#EBE1DC` | `#4C3A33` |
| `input` | `#DACCC5` | `#59443C` |
| `foreground` | `#322B26` | `#F6EEEA` |
| `muted-foreground` | `#70605A` | `#B2A097` |

## Scheme: `olive` — catalog option

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#EAF1E5` | `#062B00` |
| 30 | `#D0E6C2` | `#004B12` |
| 50 | `#49702B` | `#749E58` |
| 70 | `#2E5309` | `#92BD76` |
| 90 | `#062B00` | `#E7F3E1` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#F9FAF7` | `#151812` |
| `card` | `#FFFFFF` | `#22271C` |
| `popover` | `#FFFFFF` | `#22271C` |
| `surface-elevated` | `#FFFFFF` | `#2A3022` |
| `muted` | `#F2F4ED` | `#262B1F` |
| `secondary` | `#F2F4ED` | `#262B1F` |
| `border` | `#E3E5DA` | `#3E4532` |
| `input` | `#CDD2C3` | `#4A503C` |
| `foreground` | `#2C3025` | `#F1F4EB` |
| `muted-foreground` | `#646B56` | `#A2A98F` |

## Scheme: `graphite` — catalog option (monochrome / no-colour)

The premium minimal option: near-black accent in lt, near-white in dk, achromatic greys.

Accent:

| Step | `lt` | `dk` |
|---|---|---|
| 10 | `#F3F4F6` | `#111827` |
| 30 | `#D1D5DB` | `#374151` |
| 50 | `#1F2937` | `#E5E7EB` |
| 70 | `#111827` | `#F3F4F6` |
| 90 | `#030712` | `#F9FAFB` |

Neutrals:

| Token | `lt` | `dk` |
|---|---|---|
| `background` | `#FAFAFA` | `#141414` |
| `card` | `#FFFFFF` | `#1E1E1E` |
| `popover` | `#FFFFFF` | `#1E1E1E` |
| `surface-elevated` | `#FFFFFF` | `#282828` |
| `muted` | `#F3F3F3` | `#242424` |
| `secondary` | `#F3F3F3` | `#242424` |
| `border` | `#E0E0E0` | `#3A3A3A` |
| `input` | `#CFCFCF` | `#444444` |
| `foreground` | `#262626` | `#EDEDED` |
| `muted-foreground` | `#5C5C5C` | `#9E9E9E` |

## Derived semantic tokens (all schemes)

- `--accent` = step 50 · `--primary` = step 90 (lt dark-anchor / dk
  near-white) · `--ring` = `--accent`
- `--accent-foreground` / `--primary-foreground` = the scheme's vetted
  pair — the scheme-css plugin emits the candidate (step-10, near-white,
  near-black) maximising minimum AA contrast across the fill and its
  step-70 hover, per scheme per mode
- Hover on accent = step 70 · tint surfaces = step 10 · accent borders = step 30
- `card/popover/secondary-foreground` = `foreground`
- `--muted-hover` = color-mix of `--muted` toward `--foreground`
  (dedicated hover token — spec 17 §4)

## Status — global, does NOT re-tint per scheme

| Token | `lt` | `lt-foreground` | `dk` | `dk-foreground` |
|---|---|---|---|---|
| `success` | `#3d9b62` | `#10181a` | `#6bc489` | `#10181a` |
| `warning` | `#b48442` | `#10181a` | `#dfbe87` | `#10181a` |
| `destructive` | `#b4453b` | `#ffffff` | `#e07a6e` | `#10181a` |

Destructive hover (dedicated token, spec 17 §4): `#90372f` (lt) ·
`#c96d62` (dk).

## Shape / elevation / type

- `--radius: 0.5rem` (8px — MiDee standard); sm/md/lg/xl derived −4/−2/0/+4px
- `shadow-sm/md/lg`: lt = primary-tinted color-mix (follows scheme anchor);
  dk = black alpha 0.4/0.5/0.6 (global)
- `--font-sans`: Inter Variable (bundled, fontsource — no CDN)
- `--font-mono`: system mono stack

## Rules (mirror of spec 17 language)

1. Components reference **steps/roles**, never raw hex.
2. State change = adjacent scale step; no `/85`-style opacity states.
3. `dk` step N = `lt` step (100−N) — semantic inversion, not restated palettes.
4. Every filled token ships a vetted `-foreground` pair (WCAG AA).
5. `--ring`/`--accent`/`--primary` are aliases — retheme = swap scale + ramp.
6. `default` is itself a scheme — "reset to default" = re-apply `default`.
7. Scheme = accent scale + neutral ramp on a fixed lightness ladder;
   statuses stay global.
