// Office mode: the city without its game. The server says so when it starts (server/office.mjs); nothing in the page changes it.
export const OFFICE = typeof window !== 'undefined' && window.RSC_OFFICE === true;
