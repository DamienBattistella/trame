/** Mosaïque d'un avatar de groupe, comme Teams : 2 visages côte à côte, 3 (un à gauche, deux à
 *  droite), 4 en quarts. Chaque case : [colonne, ligne, largeur, hauteur] dans une grille 2×2.
 *  Moins de 2 visages : pas de mosaïque (les initiales du groupe). */
export type Tile = [col: number, row: number, w: number, h: number];

export function mosaicTiles(count: number): Tile[] {
  if (count >= 4) return [[1, 1, 1, 1], [2, 1, 1, 1], [1, 2, 1, 1], [2, 2, 1, 1]];
  if (count === 3) return [[1, 1, 1, 2], [2, 1, 1, 1], [2, 2, 1, 1]];
  if (count === 2) return [[1, 1, 1, 2], [2, 1, 1, 2]];
  return [];
}
