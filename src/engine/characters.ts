// 16 original playable characters. Cosmetic only. Shared by server and client.
export interface CharacterDef {
  id: number;
  key: string;
  name: string;
  theme: string;
  colors: [string, string, string];
  bio: string;
}

export const CHARACTERS: CharacterDef[] = [
  { id: 0, key: 'executive', name: 'Victor Sterling', theme: 'The Executive', colors: ['#2c3440', '#ff4057', '#d9c7a3'], bio: 'Closes deals. Never reads the fine print he wrote himself.' },
  { id: 1, key: 'magician', name: 'Mira Vance', theme: 'The Magician', colors: ['#4a2a7a', '#f5c451', '#e8c4a0'], bio: 'Makes your money disappear. Calls it misdirection.' },
  { id: 2, key: 'detective', name: 'Arthur Hale', theme: 'The Detective', colors: ['#6b4a2e', '#c9b28b', '#d8b08c'], bio: 'Asks too many questions. Already knows the answer.' },
  { id: 3, key: 'royal', name: 'Queen Isolde', theme: 'The Royal', colors: ['#8e1b2c', '#f5c451', '#f2d3b3'], bio: 'Believes the prize is rightfully hers. By blood.' },
  { id: 4, key: 'strategist', name: 'Sora Kimura', theme: 'The Strategist', colors: ['#1f3556', '#629bff', '#e6c2a2'], bio: 'Six moves ahead. Smiles only when it is already over.' },
  { id: 5, key: 'scientist', name: 'Dr. Elara Finch', theme: 'The Scientist', colors: ['#dfe6ee', '#35d69a', '#f0c9a8'], bio: 'Runs experiments. You are the experiment.' },
  { id: 6, key: 'agent', name: 'Agent Knox', theme: 'The Agent', colors: ['#15181d', '#9ca6b8', '#c99f7e'], bio: 'No past. No fingerprints. No promises.' },
  { id: 7, key: 'gambler', name: 'Lucky Rico', theme: 'The Gambler', colors: ['#1c5b45', '#c0392b', '#e0b48f'], bio: 'All in is a feeling. He feels it constantly.' },
  { id: 8, key: 'pilot', name: 'Captain Wren', theme: 'The Pilot', colors: ['#5a3a24', '#c9a35c', '#d9ad87'], bio: 'Lands the plane. Leaves with the parachute.' },
  { id: 9, key: 'inventor', name: 'Tessa Gears', theme: 'The Inventor', colors: ['#c9682a', '#f5c451', '#e8bd97'], bio: 'Built a better trap. Then walked into it.' },
  { id: 10, key: 'aristocrat', name: 'Lord Whitmore', theme: 'The Aristocrat', colors: ['#4b2e5e', '#e8d7a8', '#ecd0b4'], bio: 'Old money, older grudges, exquisite manners.' },
  { id: 11, key: 'hacker', name: 'Cipher', theme: 'The Hacker', colors: ['#101418', '#35d69a', '#c9a58a'], bio: 'Reads the room like source code. Finds the bug.' },
  { id: 12, key: 'diplomat', name: 'Ambassador Nour', theme: 'The Diplomat', colors: ['#e6dcc3', '#2a9d8f', '#d9a87c'], bio: 'Treaties are temporary. Her smile is not.' },
  { id: 13, key: 'artist', name: 'Jules Moreau', theme: 'The Artist', colors: ['#b3261e', '#f0e6d2', '#e3b490'], bio: 'Sees betrayal as performance art.' },
  { id: 14, key: 'explorer', name: 'Dante Cruz', theme: 'The Explorer', colors: ['#7a6a45', '#c0392b', '#c9986f'], bio: 'Found the lost city. Lost the map on purpose.' },
  { id: 15, key: 'negotiator', name: 'Grace Okoye', theme: 'The Negotiator', colors: ['#3a3d46', '#f5c451', '#7a4a2e'], bio: 'Never raises her voice. Never lowers her price.' },
];

export function getCharacter(id: number): CharacterDef {
  return CHARACTERS[((id % CHARACTERS.length) + CHARACTERS.length) % CHARACTERS.length];
}
