// The words the site's own code writes, in every language the site serves.
//
// Page copy lives in content/*.json. Everything else a visitor reads comes
// from here: a tool's labels, buttons, placeholders, progress and result
// states, error messages and their fixes, aria-labels, the header's and the
// footer's own words. A component never writes a sentence inline.
//
// The site's only language is English (site-config language: "en",
// locales: []), so uiStringsFor always returns `primary`.

/** Every string the site's code uses, in the primary language. */
const primary = {
  // ---- header / footer -------------------------------------------------
  skipToContent: "Skip to content",
  navMain: "Main",
  menuOpen: "Menu",
  menuClose: "Close menu",
  home: "Home",

  // ---- tool: input -----------------------------------------------------
  toolTitle: "Image to stencil",
  dropLabel: "Drop your image, or choose a file",
  dropHint: "PNG, JPEG or WebP · up to 25 MB · stays in your browser",
  chooseFile: "Choose file",
  changeFile: "Choose another image",
  trySample: "Try a sample",
  removeImage: "Remove image",
  fileName: "Selected image",

  // ---- tool: controls --------------------------------------------------
  modeSolid: "Solid",
  modeLineArt: "Line art",
  threshold: "Threshold",
  lineWidth: "Line width (line art)",
  bridgeWidth: "Bridge width",
  denoise: "Denoise",
  smoothing: "Smoothing",
  detail: "Detail",
  invert: "Invert (cut the light areas)",
  mirror: "Mirror",
  moreOptions: "More options",
  bridges: "Bridges",
  bridgesSuggested: "Suggested bridges",
  bridgeOn: "Keep bridge",
  bridgesNone: "No isolated islands in this image — nothing to bridge.",
  moveBridge: "Move",
  cancelMove: "Cancel",
  bridgeTarget: "Choose a black point on the stencil to move the selected bridge.",
  invalidSize: "Enter a width and height from 1 to 200 cm to download the PDF.",
  bridgesHint: "Select a black area to add a bridge. Amber bars show paper kept in place. Use the buttons to move or remove a bridge.",
  undoBridges: "Undo bridge changes",

  // ---- tool: primary action -------------------------------------------
  notReady: "Add an image to make a stencil",
  ready: "Make stencil",
  working: "Cutting…",

  // ---- tool: progress --------------------------------------------------
  stageLoad: "Reading your image",
  stageDetail: "Finding edges",
  stageThreshold: "Deciding what is cut and what stays",
  stageDenoise: "Cleaning speckles",
  stageBridge: "Planning bridges",
  stageRender: "Drawing the cut pattern",
  stageExport: "Writing the file",

  // ---- tool: result ----------------------------------------------------
  resultTitle: "Stencil preview",
  islandsCount: "{count} islands need bridges to stay attached",
  islandsNone: "All regions are connected. Check the stencil before cutting.",
  exportPng: "Download PNG",
  exportSvg: "Download SVG",
  exportPdf: "Download PDF (actual size)",
  cutSize: "Cut size",
  cutSizeNote: "PDF prints at exactly this size",
  widthCm: "Width (cm)",
  heightCm: "Height (cm)",
  cutStats: "{black} of {total} pixels cut",
  startOver: "Start over",
  exportWorking: "Writing your file…",
  exportRetry: "Try again",
  exportErrorEncode: "The browser could not write the file at this size. Try a smaller output — reduce the cut size or download the SVG.",
  exportErrorUnknown: "The file could not be written. Check your connection and try again — your image, edits and preview are untouched.",

  // ---- tool: states ----------------------------------------------------
  emptyResult: "The preview is empty at this threshold. There are no cuts to export.",
  emptyResultHint: "Increase the threshold to include lighter shapes, or choose a larger picture with clearer edges. PNG, JPEG and WebP are the accepted formats.",
  lineArtStats: "Line art mode — printable line art, {n}pt lines",
  solidStats: "Solid cutout mode · {n} pt bridges",
  printHint: "Set bridge width in More options. For A4 or Letter, check the printable area before exporting.",
  paperNote: "Print at 100% on paper large enough for your design.",
  errorType: "Use a PNG, JPEG or WebP file.",
  errorSize: "This file is over {limit}. Trim it or pick a smaller one.",
  errorDecode: "This image could not be read. Try re-saving it as a PNG or JPEG.",
  errorProcess: "The stencil could not be cut from this image. Your image, edits and last preview are untouched — press Make stencil to try again.",
  statusIdle: "Waiting for an image — nothing is uploaded, ever.",
  statusReady: "Image ready. Press Make stencil.",
  statusWorking: "Working in your browser — no upload.",
  statusDone: "Stencil ready. Download it below.",

  // ---- sample ----------------------------------------------------------
  sampleLabel: "Sample",
  sampleSource: "Built-in sample image, drawn in code",

  // ---- contact form ----------------------------------------------------
  formName: "Your name (optional)",
  formEmail: "Email for the reply",
  formMessage: "Message",
  formSubmit: "Send message",
  formSending: "Sending…",
  formStored: "Message received — we reply to {email}.",
  formError: "Message could not be sent. Try again, or write to hello@stencil-maker.org.",
  formInvalidEmail: "Add the email we should reply to.",
  formInvalidMessage: "Write your message first.",
} satisfies Record<string, string>;

export type UiStringKey = keyof typeof primary;
export type UiStrings = Record<UiStringKey, string>;

/** Each secondary language, keyed by its locale code ("es", "pt"). Written
 * for that market, not translated word for word: its examples, units and
 * genres are the ones its visitors know. A key left out shows the primary
 * text, which QA reports on that locale's pages. */
const translations: Record<string, Partial<UiStrings>> = {};

/** The strings of one language, the primary text filling any key it lacks. */
export function uiStringsFor(language: string): UiStrings {
  const code = (language || "").trim().toLowerCase();
  const own = translations[code] ?? translations[code.split("-")[0]] ?? {};
  return { ...primary, ...own } as UiStrings;
}

/** Fill "{name}" slots: formatMessage(t.toolErrorTooLarge, { limit: "50 MB" }). */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (slot, name: string) => (name in values ? String(values[name]) : slot));
}

/** A number as this language writes it (1,234.5 or 1.234,5). */
export function formatNumber(value: number, language: string, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language || "en", options).format(value);
}

/** A price in its own currency, as this language writes it (R$ 29,90, 9,99 €). */
export function formatPrice(amount: number, currency: string, language: string): string {
  return new Intl.NumberFormat(language || "en", { style: "currency", currency }).format(amount);
}
