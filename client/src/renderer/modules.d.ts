/// <reference types="vite/client" />

// A component's stylesheet is typed by the `Name.module.scss.d.ts` beside
// it, which tool/scss-types.mjs writes (`npm run check`, `npm run dev`), so
// a class the module does not have is a type error. There is deliberately
// no `*.module.scss` wildcard here: a module without its typing fails too.
