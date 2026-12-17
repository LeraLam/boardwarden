// Applies the chosen Night / Day mode before the first paint, so that the page does not flash.
// Plain script, loaded blocking from <head>; scripts/mode.ts wires the button afterwards.
(function () {
  try {
    var choix = localStorage.getItem('boardwarden.mode');
    if (choix === 'nuit' || choix === 'jour') document.documentElement.classList.add(choix);
  } catch (erreur) {
    // Storage can be blocked: the stylesheet then follows the system preference.
  }
})();
