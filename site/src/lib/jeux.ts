/** The games of the examples gallery, in the order they are shown. */
import { depotGithub } from './depot';

export type EtatJeu = 'available' | 'planned';

export interface Jeu {
  /** Last segment of the page, and folder under `examples/` on GitHub. */
  readonly slug: string;
  readonly nom: string;
  readonly etat: EtatJeu;
  /** What the game shows about Boardwarden, in one sentence. */
  readonly phrase: string;
  /** Seats, randomness, hidden information. */
  readonly traits: readonly string[];
  /** Whether the game has a page on this site. */
  readonly page: boolean;
}

/** The GitHub folder of an example workspace. */
export const dossierGithub = (slug: string): string => `${depotGithub}/tree/main/examples/${slug}`;

export const jeux: readonly Jeu[] = [
  {
    slug: 'goose',
    nom: 'Game of the Goose',
    etat: 'available',
    phrase:
      'A race over 63 squares with one die: the board is public, only the dice are drawn from the seed.',
    traits: ['2–4 seats', 'Dice', 'Complete information'],
    page: true,
  },
  {
    slug: 'poker',
    nom: 'Five-card showdown poker',
    etat: 'available',
    phrase:
      'Five closed cards each and one round of betting: the other hands stay on the server until the showdown.',
    traits: ['2–6 seats', 'Shuffled deck', 'Hidden hands'],
    page: true,
  },
  {
    slug: 'connect-four',
    nom: 'Connect Four',
    etat: 'available',
    phrase: 'Four in a row on a 7 by 6 grid: no randomness, no secret, a pure alignment test.',
    traits: ['2 seats', 'No randomness', 'Complete information'],
    page: true,
  },
  {
    slug: 'threejs',
    nom: 'Tic-tac-toe (three.js)',
    etat: 'available',
    phrase:
      'A three.js board on a real server: grid, pieces and click picking from @boardwarden/three.',
    traits: ['2 seats', 'No randomness', 'three.js'],
    page: false,
  },
  {
    slug: 'battleship',
    nom: 'Battleship',
    etat: 'planned',
    phrase: 'Two hidden boards: a view must tell a hit from a miss and never show a ship.',
    traits: [],
    page: false,
  },
  {
    slug: 'yahtzee',
    nom: 'Yahtzee',
    etat: 'planned',
    phrase: 'Five dice, three rolls: seeded randomness in the middle of a turn.',
    traits: [],
    page: false,
  },
  {
    slug: 'rock-paper-scissors',
    nom: 'Rock–paper–scissors',
    etat: 'planned',
    phrase: 'Simultaneous secret moves: both seats are awaited at once.',
    traits: [],
    page: false,
  },
];

/** Where the card of a game leads: its page, its GitHub folder, or nowhere while it is planned. */
export function lienDuJeu(jeu: Jeu): string | undefined {
  if (jeu.etat === 'planned') return undefined;
  return jeu.page ? `/examples/${jeu.slug}` : dossierGithub(jeu.slug);
}

/** The three games that have a page, in reading order. */
export const jeuxAvecPage: readonly Jeu[] = jeux.filter((jeu) => jeu.page);
