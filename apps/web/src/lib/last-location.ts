const KEY = 'crmsociais:last-location';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Última sub-conta aberta: só o id, nunca o nome (FND-11.3). */
export function getLastLocationId(): string | null {
  try {
    const value = localStorage.getItem(KEY);
    return value && UUID.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function setLastLocationId(id: string) {
  try {
    if (UUID.test(id)) localStorage.setItem(KEY, id);
  } catch {
    // Armazenamento bloqueado (modo privado): só perde a lembrança.
  }
}

export function clearLastLocationId() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // idem
  }
}
