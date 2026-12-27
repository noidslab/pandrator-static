/** Where the staged files are, for code running in a worker. */
export function assetRoot(): string {
  // Production workers live at <base>/assets/<name>.js, so '../' is the
  // deployment base even under a subdirectory (M09.9).
  return import.meta.env.PROD
    ? new URL('../', import.meta.url).href
    : new URL(import.meta.env.BASE_URL, `${self.location.origin}/`).href;
}
