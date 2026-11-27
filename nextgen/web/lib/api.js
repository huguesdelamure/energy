// Appels à /next/api/ ; les dates arrivent en ISO et sont converties en millisecondes par les pages.
const BASE = "/next/api/";

export class ApiError extends Error {}

export async function get(endpoint, params = {}, signal) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== "")).toString();
  let res;
  try {
    res = await fetch(BASE + endpoint + (qs ? `?${qs}` : ""), { signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Le serveur ne répond pas.");
  }
  let body;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(`Réponse illisible (HTTP ${res.status}).`);
  }
  if (!res.ok) throw new ApiError(body.error || `Erreur HTTP ${res.status}.`);
  return body;
}

export const t = (iso) => Date.parse(iso);
