// A message Flow found separate parts in (#107 stage 2, #108).
// Flow splitting is turned off so Flow never suggests or creates Plan cards from chat; this panel stays hidden even for
// older conversations that still have a saved splitProposal in their journal.
(() => {
  const $ = id => document.getElementById(id), api = window.relayUI, section = $('split-offer');
  if (!section || !api) return;

  function draw() {
    section.hidden = true;
  }

  window.addEventListener('relay-state', draw);
  window.addEventListener('relay-flow', draw);
  window.relaySplitOffer = { draw, open: () => false };
  draw();
})();
