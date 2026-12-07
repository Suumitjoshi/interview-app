import { Agent, fetch as undiciFetch } from 'undici';

// One shared pool so the TLS handshake is not repeated for every question.
const agent = new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000 });

export const keepAliveFetch = (url, init) => undiciFetch(url, { ...init, dispatcher: agent });
