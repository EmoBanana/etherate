const url = import.meta.env.VITE_API_URL?.trim();

/**
 * The Etherate API: VITE_API_URL when set; in development, the backend's local
 * port; in a build, the server the app was loaded from (npm start serves it).
 */
export const API_URL = (url || (import.meta.env.DEV ? "http://localhost:8787" : "")).replace(/\/+$/, "");

/** Sent as a bearer token on POST /jobs and POST /jobs/:id/cancel when set. */
export const API_TOKEN = import.meta.env.VITE_API_TOKEN?.trim() || undefined;

/** Where the API is, for showing: the page's own address when the app is served by the API. */
export const API_ORIGIN = API_URL || window.location.origin;
