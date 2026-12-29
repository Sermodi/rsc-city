// The programs whose agents live in the city: how they are called and what logo they wear. Names are the same in every language.
export const PROVIDERS = {
  claude: { name: 'Claude Code', logo: 'logos/claude.png', color: 0xd97757 },
  codex: { name: 'Codex', logo: 'logos/openai.svg', color: 0x10a37f },
  antigravity: { name: 'Antigravity', logo: 'logos/antigravity.png', color: 0x6d5dfc },
  hermes: { name: 'Hermes', logo: 'logos/hermes.png', color: 0xffd700, watchOnly: true }, // its database is read-only: the city watches it, it does not write to it
};
export const providerOf = (p) => PROVIDERS[p] || PROVIDERS.claude;
export const logo = (p) => providerOf(p).logo;
// a watched program is only read: its agents are never offered work, launched, or whipped into "working"
export const watchOnly = (p) => !!PROVIDERS[p || 'claude']?.watchOnly;
