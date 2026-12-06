const url = import.meta.env.VITE_API_URL?.trim();

/** The Etherate API. Defaults to the backend's local port. */
export const API_URL = (url || "http://localhost:8787").replace(/\/+$/, "");

/** Sent as a bearer token on POST /jobs and POST /jobs/:id/cancel when set. */
export const API_TOKEN = import.meta.env.VITE_API_TOKEN?.trim() || undefined;
