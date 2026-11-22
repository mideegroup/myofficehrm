# @myofficehrm/web

Admin + ESS web surfaces in one React + Vite app (spec `02` §11, F11).
Consumes `packages/theme` + `packages/ui`.

`pnpm -F @myofficehrm/web dev` serves on :5173. Scheme + dark mode persist
to `localStorage` and are restored pre-paint by the inline script in
`index.html` (spec `17` §6 — a visible theme flash is a defect).
