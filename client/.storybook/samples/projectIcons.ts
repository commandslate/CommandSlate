// The logos of the invented projects the website's stills show, so every tile
// on the sidebar's rail is a picture and not a letter. The staged samples here
// take each as a data URL (iconUrl); the engine-run stills (e2e/stills/) write
// it to disk as the project's own logo.

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;

/** [svg] as the data URL the engine tells a client a project's icon as. */
export const iconUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** [mark], drawn on a 128 square, over a gradient tile. */
const icon = (from: string, to: string, mark: string) =>
  svg(
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="64" height="64" rx="15" fill="url(#g)"/><g transform="scale(.5)">${mark}</g>`,
  );

/** A ringed planet. */
export const ORBITAL_ICON = icon(
  "#5b6cf0",
  "#2a2f8f",
  `<g transform="rotate(-24 64 64)"><path d="M18 64a46 15 0 0 1 92 0" fill="none" stroke="#aeb8ff" stroke-width="7"/><circle cx="64" cy="64" r="26" fill="#fff"/><path d="M18 64a46 15 0 0 0 92 0" fill="none" stroke="#aeb8ff" stroke-width="7"/></g>`,
);

/** A four-point star and its trail. */
export const STARFALL_ICON = icon(
  "#d94f9d",
  "#5a1f7a",
  `<path d="M22 106 62 66M22 78l22-22M50 106l22-22" stroke="#ffb3dc" stroke-width="7" stroke-linecap="round"/><path d="M80 18q5 25 30 30-25 5-30 30-5-25-30-30 25-5 30-30z" fill="#fff"/>`,
);

/** Columns that add up. */
export const LEDGER_ICON = icon(
  "#35b37e",
  "#0d5c46",
  `<g fill="#fff"><rect x="28" y="66" width="18" height="24" rx="4"/><rect x="55" y="48" width="18" height="42" rx="4"/><rect x="82" y="28" width="18" height="62" rx="4"/></g><path d="M28 104h72" stroke="#a5ecce" stroke-width="7" stroke-linecap="round"/>`,
);

/** A page with its corner turned. */
export const FIELD_NOTES_ICON = icon(
  "#f5b041",
  "#c4661a",
  `<path d="M36 22h38l20 20v58a6 6 0 0 1-6 6H36a6 6 0 0 1-6-6V28a6 6 0 0 1 6-6z" fill="#fff"/><path d="M74 22v14a6 6 0 0 0 6 6h14z" fill="#f7cf8d"/><path d="M44 60h36M44 74h36M44 88h22" stroke="#c4661a" stroke-width="6" stroke-linecap="round"/>`,
);

/** A pin on the map. */
export const ATLAS_ICON = icon(
  "#2bb8c4",
  "#0f5f80",
  `<path d="M22 92q21-14 42 0t42 0" fill="none" stroke="#a6ebf0" stroke-width="7" stroke-linecap="round"/><path d="M64 100C46 78 36 66 36 50a28 28 0 0 1 56 0c0 16-10 28-28 50z" fill="#fff"/><circle cx="64" cy="50" r="11" fill="#14728f"/>`,
);

/** Northwind: a compass needle on deep blue. */
export const NORTHWIND_ICON = svg(
  '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f6fde"/><stop offset="1" stop-color="#173a8a"/></linearGradient></defs><rect width="64" height="64" rx="15" fill="url(#g)"/><circle cx="32" cy="32" r="17" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2.5"/><path d="M32 12 38 32H26z" fill="#fff"/><path d="M32 52 26 32h12z" fill="#fff" fill-opacity=".45"/>',
);

/** Fieldnotes: a leaf on green, the developer's own app. */
export const FIELDNOTES_ICON = svg(
  '<rect width="64" height="64" rx="15" fill="#1f8a5b"/><path d="M18 46c0-17 11-28 30-30-1 19-12 30-29 30z" fill="#e9f7ef"/><path d="M20 44 40 24" stroke="#1f8a5b" stroke-width="3" stroke-linecap="round"/>',
);

/** Harbor Labs: a client's waves on coral. */
export const HARBOR_ICON = svg(
  '<rect width="64" height="64" rx="15" fill="#e8613c"/><path d="M12 30c5-5 10-5 15 0s10 5 15 0 10-5 10-5M12 41c5-5 10-5 15 0s10 5 15 0 10-5 10-5" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>',
);

/** dotfiles: a shell prompt. */
export const DOTFILES_ICON = icon("#5a6472", "#272c34", `<path d="M34 42l24 22-24 22M70 88h26" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`);
