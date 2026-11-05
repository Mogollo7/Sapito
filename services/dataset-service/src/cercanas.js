/**
 * «Cerca de ti» (pedido 006): para un punto, la distancia a la zona de distribución de cada especie del catálogo publicado.
 * La zona de una especie = sus puntos de ocurrencia (dataset.gbif_ocurrencia, los mismos que entran al paquete); la distancia es
 * al punto más cercano. Nunca sale una coordenada: solo `id` (taxon_id) y la distancia en km, redondeada a 1 km.
 * Las especies sin ningún punto de ocurrencia no se pueden ordenar y no aparecen.
 */
const km = (la, lo) => `6371 * 2 * ASIN(SQRT(POWER(SIN(RADIANS(${la} - $1) / 2), 2)
  + COS(RADIANS($1)) * COS(RADIANS(${la})) * POWER(SIN(RADIANS(${lo} - $2) / 2), 2)))`;

/** @returns {Promise<{ id: string, distancia_km: number }[]>} más cercana primero. */
async function porZona(db, lat, lon) {
  const { rows } = await db.query(`
    SELECT ep.taxon_id AS id, ROUND(MIN(${km('g.latitud', 'g.longitud')})::numeric)::float8 AS distancia_km
    FROM dataset.especie_publica ep JOIN dataset.gbif_ocurrencia g ON g.especie_id = ep.especie_id
    GROUP BY ep.taxon_id ORDER BY MIN(${km('g.latitud', 'g.longitud')}), ep.taxon_id`, [lat, lon]);
  return rows;
}

module.exports = { porZona };
