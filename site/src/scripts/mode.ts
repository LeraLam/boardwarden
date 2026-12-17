/**
 * Night / Day switch. The choice lives in `localStorage` under `boardwarden.mode`
 * (`nuit` or `jour`); no cookie. Without a stored choice the stylesheet follows
 * the system through `prefers-color-scheme`. `public/mode-initial.js` applies the
 * stored choice before the first paint; this module wires the button.
 */
import { lireChoix, mediasDesIcones, type Mode } from '../lib/mode-choisi.js';

const cle = 'boardwarden.mode';

function choixMemorise(): Mode | null {
  try {
    return lireChoix(localStorage.getItem(cle));
  } catch {
    return null;
  }
}

function memoriser(mode: Mode): void {
  try {
    localStorage.setItem(cle, mode);
  } catch {
    // Storage can be blocked: the choice then only lasts for this page.
  }
}

function modeActuel(): Mode {
  const classes = document.documentElement.classList;
  if (classes.contains('jour')) return 'jour';
  if (classes.contains('nuit')) return 'nuit';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'jour' : 'nuit';
}

/** Points the tab at the favicon of the chosen mode, or back at the system one. */
function accorderIcones(choix: Mode | null): void {
  const medias = mediasDesIcones(choix);
  for (const lien of document.querySelectorAll<HTMLLinkElement>('link[data-icone]')) {
    const mode = lireChoix(lien.dataset.icone ?? null);
    if (mode !== null) lien.media = medias[mode];
  }
}

function appliquer(mode: Mode): void {
  const classes = document.documentElement.classList;
  classes.remove('jour', 'nuit');
  classes.add(mode);
  accorderIcones(mode);
}

/** The label stays "Day mode"; only `aria-pressed` follows the mode (true in Day). */
function afficher(bouton: HTMLButtonElement, mode: Mode): void {
  bouton.setAttribute('aria-pressed', String(mode === 'jour'));
}

const choix = choixMemorise();
if (choix !== null) appliquer(choix);

for (const bouton of document.querySelectorAll<HTMLButtonElement>('[data-bascule-mode]')) {
  afficher(bouton, modeActuel());
  bouton.addEventListener('click', () => {
    const suivant: Mode = modeActuel() === 'jour' ? 'nuit' : 'jour';
    appliquer(suivant);
    memoriser(suivant);
    for (const autre of document.querySelectorAll<HTMLButtonElement>('[data-bascule-mode]')) {
      afficher(autre, suivant);
    }
  });
}
