// Office mode: the city without its game, for work. Whoever starts the city chooses it, and the page cannot change it.
// It hides the game; it does not lock it: the same person can start the city without it.
const value = (process.env.RSC_CITY_OFFICE || '').trim();
const no = /^(0|false|no|off)?$/i.test(value);
export const OFFICE = process.argv.includes('--office') || !no;
// better without the game than with it by mistake
if (!no && !/^(1|true|yes|on)$/i.test(value)) console.error(`[rsc-city] RSC_CITY_OFFICE is "${value}", and it should be 1 or 0: starting in office mode`);
