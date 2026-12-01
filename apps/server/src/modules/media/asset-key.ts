/** Chave gerada no servidor (FND-09.1); os dois ids são uuid, então não há como sair da pasta. */
export const assetStorageKey = (locationId: string, assetId: string) =>
  `locations/${locationId}/assets/${assetId}`;
