'use strict';

// The stable issuer was verified against the public 5.9.1 installer.
// A rotation requires an explicit migration for existing offline licenses.
const COMMERCIAL = 'b225f4914df7908a4fe8d712042865d862ae8abbaae5c810fa7f11919c44dba7';
const QA = '5766556065c8c055fb2c4ec1cfb6b6b336aa5a0423b273b5d094b82b4bd34315';

function matchesReleaseIssuer(mode,spki) {
  return mode === 'commercial' ? spki === COMMERCIAL : mode === 'qa' && spki !== COMMERCIAL;
}

module.exports = {COMMERCIAL,QA,matchesReleaseIssuer};
