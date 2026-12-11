export interface RoomSession {
  code: string;
  id: string;
  name: string;
  avatarUrl?: string;
}

const LAST_GUEST_ROOM = 'imposter_lastGuestRoom';

export const readGuestSession = (): RoomSession | null => {
  try {
    const code = sessionStorage.getItem('imposter_gameCode');
    const id = sessionStorage.getItem('imposter_playerId');
    const name = sessionStorage.getItem('imposter_playerName');
    if (code && id && sessionStorage.getItem('imposter_networkHost') !== 'true') {
      return { code, id, name: name ?? '', avatarUrl: sessionStorage.getItem('imposter_avatarUrl') ?? undefined };
    }
    if (code && id) return null;
  } catch {
    // Some embedded browsers block session storage.
  }

  try {
    const saved = JSON.parse(localStorage.getItem(LAST_GUEST_ROOM) ?? 'null');
    return typeof saved?.code === 'string' && typeof saved.id === 'string' && typeof saved.name === 'string' ? saved : null;
  } catch {
    return null;
  }
};

export const saveRoomSession = ({ code, id, name, avatarUrl }: RoomSession, networkHost: boolean) => {
  try {
    sessionStorage.setItem('imposter_gameCode', code);
    sessionStorage.setItem('imposter_playerId', id);
    sessionStorage.setItem('imposter_playerName', name);
    sessionStorage.setItem('imposter_networkHost', String(networkHost));
    sessionStorage.removeItem('imposter_avatarUrl');
    if (avatarUrl) sessionStorage.setItem('imposter_avatarUrl', avatarUrl);
  } catch {
    // A large photo must not prevent resuming the seat.
  }

  if (!networkHost) {
    try {
      localStorage.setItem(LAST_GUEST_ROOM, JSON.stringify({ code, id, name }));
    } catch {
      // Rejoin still works in this tab if persistent storage is unavailable.
    }
  }
};

export const clearRoomSession = (roomCode?: string, playerId?: string) => {
  try {
    for (const key of ['gameCode', 'playerId', 'playerName', 'networkHost', 'avatarUrl']) {
      sessionStorage.removeItem(`imposter_${key}`);
    }
  } catch {
    // The game itself can run without browser storage.
  }
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_GUEST_ROOM) ?? 'null');
    if (saved?.code === roomCode && saved?.id === playerId) localStorage.removeItem(LAST_GUEST_ROOM);
  } catch {
    // The current tab's session is already cleared.
  }
};
