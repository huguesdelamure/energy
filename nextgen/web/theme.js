// Thème avant le premier rendu (script classique, chargé dans <head>) : choix mémorisé, sinon réglage du système.
(function () {
  var t = null;
  try { t = localStorage.getItem("theme"); } catch (e) { /* stockage indisponible : réglage du système */ }
  if (t !== "light" && t !== "dark") t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = t;
})();
