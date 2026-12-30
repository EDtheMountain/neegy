// The characters a player can pick. Shared by the dashboard, the game and the
// server, which uses it to refuse anything that is not on this list.
//
// The ids are saved in profiles and sent over the network: do not rename them.
// `product` is what has to be bought first (see ENTITLEMENTS in
// server/store.mjs); a character without one is free.
//
// What a character does in a match lives with its model: see hazmat.js.
export const DEFAULT_CHARACTER = "neegy";

export const CHARACTERS = {
  neegy: { name: "Neegy", gun: "Rifle", perks: ["Standard damage", "1 bullet per click"] },
  hazmat: { name: "Hazmat", product: "hazmat", gun: "AK", perks: ["+10% damage", "2 bullets per click"] },
};

export function validCharacter(id) {
  return typeof id === "string" && Object.hasOwn(CHARACTERS, id) ? id : DEFAULT_CHARACTER;
}

// The character someone actually gets: their pick if it is free or they have
// bought it, otherwise the default. `owned` is the player's entitlements.
export function playableCharacter(id, owned) {
  const picked = validCharacter(id);
  const { product } = CHARACTERS[picked];
  return !product || owned?.[product] === true ? picked : DEFAULT_CHARACTER;
}
