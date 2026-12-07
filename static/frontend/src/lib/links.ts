/** The Beamdrop documentation site (source in docs-site/). */
export const DOCS_URL = "https://docs.beamdrop.cloud";

/** A page on the documentation site, e.g. docsUrl("/api"). */
export const docsUrl = (path = "/") => `${DOCS_URL}${path}`;
