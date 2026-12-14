const JOIN_TIMEOUT_MS = 15000;

function getRelayUrl() {
  const configuredUrl = process.env.REACT_APP_COLLABORATION_SERVER_URL;
  if (configuredUrl) {
    return configuredUrl;
  }
  if (process.env.NODE_ENV === 'development') {
    return 'ws://localhost:3001/collaboration';
  }
  throw new Error(
    'Collaboration is not configured. Set REACT_APP_COLLABORATION_SERVER_URL to the WebSocket relay URL.'
  );
}

function getMembers(session) {
  return Array.from(session.members.values());
}

function notify(session, event, payload) {
  session.listeners.forEach(listener => {
    if (listener[event]) {
      listener[event](payload);
    }
  });
}

function notifyMembers(session) {
  session.room.members = getMembers(session);
  notify(
    session,
    'members',
    session.room.members.filter(member => member.memberId !== session.room.memberId)
  );
}

function rejectPendingSaves(session, error) {
  session.pendingSaves.forEach(pending => {
    window.clearTimeout(pending.timeout);
    pending.reject(error);
  });
  session.pendingSaves.clear();
}

function createSession(room, socket, members) {
  const session = {
    room,
    socket,
    members: new Map((members || []).map(member => [member.memberId, member])),
    listeners: new Set(),
    pendingSaves: new Map(),
    nextRequestId: 0,
    intentionalLeave: false,
    disconnected: false,
  };
  const self = {
    memberId: room.memberId,
    displayName: room.displayName,
    color: room.color,
  };
  session.members.set(room.memberId, self);
  room.members = getMembers(session);
  room.transportSession = session;

  socket.addEventListener('message', event => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      notify(session, 'error', new Error('The collaboration relay sent invalid data.'));
      return;
    }

    if (!message || typeof message !== 'object') {
      return;
    }

    if (message.type === 'members') {
      session.members = new Map(
        (message.members || []).map(member => [member.memberId, member])
      );
      notifyMembers(session);
    } else if (message.type === 'cursor') {
      notify(session, 'cursor', message.cursor);
    } else if (message.type === 'project_update') {
      session.room.projectFile = message.projectFile;
      session.room.revision = message.revision;
      notify(session, 'project', message);
    } else if (message.type === 'project_ack') {
      const pending = session.pendingSaves.get(message.requestId);
      if (pending) {
        window.clearTimeout(pending.timeout);
        session.pendingSaves.delete(message.requestId);
        session.room.revision = message.revision;
        pending.resolve(message.revision);
      }
    } else if (message.type === 'error') {
      const error = new Error(message.message || 'The collaboration relay reported an error.');
      const pending = session.pendingSaves.get(message.requestId);
      if (pending) {
        window.clearTimeout(pending.timeout);
        session.pendingSaves.delete(message.requestId);
        pending.reject(error);
      } else {
        notify(session, 'error', error);
      }
    } else if (message.type === 'room_closed') {
      if (!session.disconnected) {
        session.disconnected = true;
        notify(session, 'disconnected');
      }
    }
  });

  socket.addEventListener('close', () => {
    rejectPendingSaves(session, new Error('The collaboration server was closed.'));
    if (!session.intentionalLeave && !session.disconnected) {
      session.disconnected = true;
      notify(session, 'disconnected');
    }
  });
  socket.addEventListener('error', () => {
    if (!session.intentionalLeave) {
      notify(session, 'error', new Error('The collaboration connection was interrupted.'));
    }
  });

  return session;
}

function connectToRoom(action, name, password, displayName, color) {
  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = new WebSocket(getRelayUrl());
    } catch (error) {
      reject(error);
      return;
    }

    let session = null;
    let settled = false;
    const timeout = window.setTimeout(() => {
      fail(new Error('Could not reach the collaboration server. Check your connection and try again.'));
    }, JOIN_TIMEOUT_MS);

    const fail = error => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeout);
      socket.close();
      reject(error);
    };

    socket.addEventListener('open', () => {
      try {
        socket.send(JSON.stringify({
          type: action,
          name,
          password,
          displayName,
          color,
        }));
      } catch (error) {
        fail(error);
      }
    });

    socket.addEventListener('message', event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (error) {
        fail(new Error('The collaboration relay sent invalid data.'));
        return;
      }

      if (!session) {
        if (message.type === 'error') {
          fail(new Error(message.message || 'Could not connect to that server.'));
          return;
        }
        if (message.type !== (action === 'create' ? 'created' : 'joined')) {
          return;
        }

        settled = true;
        window.clearTimeout(timeout);
        const room = {
          id: message.roomId,
          memberId: message.memberId,
          name: name.trim(),
          password,
          displayName,
          color,
          revision: message.revision,
          projectFile: message.projectFile,
          isCreator: action === 'create',
        };
        session = createSession(room, socket, message.members);
        resolve(room);
      }
    });

    socket.addEventListener('error', () => {
      const error = new Error('Could not connect to the collaboration server.');
      if (!session) {
        fail(error);
      } else {
        notify(session, 'error', error);
      }
    });
    socket.addEventListener('close', () => {
      if (!session) {
        fail(new Error('The collaboration server closed before you could join.'));
      }
    });
  });
}

export function createRoom(name, password, displayName, color) {
  return connectToRoom('create', name, password, displayName, color);
}

export function joinRoom(name, password, displayName, color) {
  return connectToRoom('join', name, password, displayName, color);
}

export function subscribeToRoom(room, callbacks) {
  const session = room.transportSession;
  session.listeners.add(callbacks);
  callbacks.members(
    getMembers(session).filter(member => member.memberId !== room.memberId)
  );
  return {
    unsubscribe: () => session.listeners.delete(callbacks),
  };
}

export function saveRoomProject(room, projectFile) {
  const session = room.transportSession;
  return new Promise((resolve, reject) => {
    const requestId = ++session.nextRequestId;
    const timeout = window.setTimeout(() => {
      session.pendingSaves.delete(requestId);
      reject(new Error('The server did not confirm the shared animation update.'));
    }, JOIN_TIMEOUT_MS);
    session.pendingSaves.set(requestId, { resolve, reject, timeout });
    try {
      if (session.socket.readyState !== WebSocket.OPEN) {
        throw new Error('The collaboration server is not connected.');
      }
      session.socket.send(JSON.stringify({
        type: 'project_update',
        requestId,
        projectFile,
      }));
    } catch (error) {
      window.clearTimeout(timeout);
      session.pendingSaves.delete(requestId);
      reject(error);
    }
  });
}

export function sendRoomCursor(room, cursor) {
  const session = room.transportSession;
  try {
    if (session.socket.readyState !== WebSocket.OPEN) {
      throw new Error('The collaboration server is not connected.');
    }
    session.socket.send(JSON.stringify({ type: 'cursor', cursor }));
    return Promise.resolve();
  } catch (error) {
    return Promise.reject(error);
  }
}

export function leaveRoom(room) {
  const session = room.transportSession;
  if (!session) {
    return Promise.resolve();
  }

  session.intentionalLeave = true;
  rejectPendingSaves(session, new Error('The collaboration server was closed.'));
  if (session.socket.readyState === WebSocket.OPEN) {
    session.socket.send(JSON.stringify({ type: 'leave' }));
  }
  session.socket.close();
  return Promise.resolve();
}
