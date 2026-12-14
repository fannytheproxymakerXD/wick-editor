// Use PeerJS's bundled CommonJS export because Webpack 4 cannot parse its source private class fields.
const Peer = require('peerjs').default;

const ROOM_PREFIX = 'wickroom';
const JOIN_TIMEOUT_MS = 15000;

function getRoomPeerId(name) {
  const normalizedName = name.trim().toLowerCase();
  let first = 2166136261;
  let second = 5381;

  for (let i = 0; i < normalizedName.length; i++) {
    const code = normalizedName.charCodeAt(i);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }

  return `${ROOM_PREFIX}${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
}

function waitForPeer(peer) {
  return new Promise((resolve, reject) => {
    const onOpen = id => {
      peer.removeListener('error', onError);
      resolve(id);
    };
    const onError = error => {
      peer.removeListener('open', onOpen);
      peer.destroy();
      reject(error);
    };

    peer.on('open', onOpen);
    peer.on('error', onError);
  });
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
  const peers = getMembers(session).filter(member => member.memberId !== session.room.memberId);
  session.room.members = getMembers(session);
  notify(session, 'members', peers);
}

function sendToConnections(session, message, exceptMemberId) {
  session.connections.forEach((connection, memberId) => {
    if (memberId !== exceptMemberId && connection.open) {
      try {
        connection.send(message);
      } catch (error) {
        connection.close();
        removeMember(session, memberId);
      }
    }
  });
}

function removeMember(session, memberId) {
  if (!session.members.has(memberId)) {
    return;
  }

  session.members.delete(memberId);
  session.connections.delete(memberId);
  notifyMembers(session);
  sendToConnections(session, { type: 'members', members: getMembers(session) });
}

function publishProjectFromMember(session, message, memberId) {
  if (typeof message.projectFile !== 'string') {
    return;
  }

  session.room.projectFile = message.projectFile;
  session.room.revision += 1;
  const update = {
    type: 'project_update',
    projectFile: message.projectFile,
    revision: session.room.revision,
  };

  notify(session, 'project', update);
  sendToConnections(session, update, memberId);

  if (memberId) {
    const connection = session.connections.get(memberId);
    if (connection && connection.open) {
      connection.send({
        type: 'project_ack',
        requestId: message.requestId,
        revision: session.room.revision,
      });
    }
  }
}

function attachHostConnection(session, connection) {
  const memberId = connection.peer;
  let member = null;

  const reject = message => {
    if (connection.open) {
      connection.send({ type: 'join_rejected', message });
      window.setTimeout(() => connection.close(), 100);
    }
  };

  connection.on('data', message => {
    if (!message || typeof message !== 'object') {
      return;
    }

    if (!member) {
      if (message.type !== 'join') {
        reject('Invalid server request.');
        return;
      }
      if (message.password !== session.room.password) {
        reject('Server not found or password is incorrect.');
        return;
      }
      if (session.members.size >= 5) {
        reject('This server is full (maximum 5 animators).');
        return;
      }

      member = {
        memberId,
        displayName: String(message.displayName || 'Animator').slice(0, 32),
        color: /^#[0-9a-f]{6}$/i.test(message.color) ? message.color : '#8873f6',
      };
      session.members.set(memberId, member);
      session.connections.set(memberId, connection);

      connection.send({
        type: 'joined',
        memberId: session.room.memberId,
        displayName: session.room.displayName,
        color: session.room.color,
        projectFile: session.room.projectFile,
        revision: session.room.revision,
        members: getMembers(session),
      });
      notifyMembers(session);
      sendToConnections(session, { type: 'members', members: getMembers(session) }, memberId);
      return;
    }

    if (message.type === 'cursor') {
      const cursor = { ...message.cursor, memberId };
      notify(session, 'cursor', cursor);
      sendToConnections(session, { type: 'cursor', cursor }, memberId);
    } else if (message.type === 'project_update') {
      publishProjectFromMember(session, message, memberId);
    } else if (message.type === 'leave') {
      connection.close();
    }
  });

  connection.on('close', () => removeMember(session, memberId));
  connection.on('error', () => removeMember(session, memberId));
}

function createSession(room, peer, hostConnection) {
  const self = {
    memberId: room.memberId,
    displayName: room.displayName,
    color: room.color,
  };
  const session = {
    room,
    peer,
    hostConnection,
    members: new Map([[room.memberId, self]]),
    connections: new Map(),
    listeners: new Set(),
    pendingSaves: new Map(),
    nextRequestId: 0,
  };

  room.members = [self];
  room.transportSession = session;
  return session;
}

function handleGuestMessage(session, message) {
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
  }
}

export async function createRoom(name, password, displayName, color) {
  const peer = new Peer(getRoomPeerId(name));
  await waitForPeer(peer);

  const room = {
    id: peer.id,
    memberId: peer.id,
    name: name.trim(),
    password,
    displayName,
    color,
    revision: 0,
    projectFile: null,
    isCreator: true,
  };
  const session = createSession(room, peer);
  peer.on('connection', connection => attachHostConnection(session, connection));
  peer.on('error', error => {
    notify(session, 'error', error);
  });

  return room;
}

export async function joinRoom(name, password, displayName, color) {
  const peer = new Peer();
  const memberId = await waitForPeer(peer);
  const hostId = getRoomPeerId(name);

  return new Promise((resolve, reject) => {
    const connection = peer.connect(hostId, { reliable: true });
    let settled = false;
    const timeout = window.setTimeout(() => {
      finishWithError(new Error('Could not reach that server. Check its name and try again.'));
    }, JOIN_TIMEOUT_MS);
    let session = null;

    const finishWithError = error => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeout);
      peer.destroy();
      reject(error);
    };

    connection.on('open', () => {
      connection.send({ type: 'join', password, displayName, color });
    });

    connection.on('data', message => {
      if (!message || typeof message !== 'object') {
        return;
      }
      if (settled) {
        if (session) {
          handleGuestMessage(session, message);
        }
        return;
      }

      if (message.type === 'join_rejected') {
        finishWithError(new Error(message.message || 'Could not join that server.'));
        return;
      }
      if (message.type !== 'joined') {
        return;
      }

      settled = true;
      window.clearTimeout(timeout);
      const room = {
        id: hostId,
        memberId,
        name: name.trim(),
        password,
        displayName,
        color,
        revision: message.revision,
        projectFile: message.projectFile,
        isCreator: false,
      };
      session = createSession(room, peer, connection);
      session.members = new Map(
        (message.members || []).map(member => [member.memberId, member])
      );
      session.members.set(memberId, { memberId, displayName, color });
      room.members = getMembers(session);
      resolve(room);
    });

    connection.on('close', () => {
      if (!settled) {
        finishWithError(new Error('The server closed before you could join.'));
      } else if (session) {
        notify(session, 'disconnected');
      }
    });
    connection.on('error', error => {
      if (!settled) {
        finishWithError(error);
      } else if (session) {
        notify(session, 'error', error);
      }
    });
    peer.on('error', error => {
      if (!settled) {
        finishWithError(error);
      } else if (session) {
        notify(session, 'error', error);
      }
    });
  });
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
  if (room.isCreator) {
    room.projectFile = projectFile;
    room.revision += 1;
    sendToConnections(session, {
      type: 'project_update',
      projectFile,
      revision: room.revision,
    });
    return Promise.resolve(room.revision);
  }

  return new Promise((resolve, reject) => {
    const requestId = ++session.nextRequestId;
    const timeout = window.setTimeout(() => {
      session.pendingSaves.delete(requestId);
      reject(new Error('The server did not confirm the shared animation update.'));
    }, JOIN_TIMEOUT_MS);
    session.pendingSaves.set(requestId, { resolve, reject, timeout });
    try {
      session.hostConnection.send({
        type: 'project_update',
        requestId,
        projectFile,
      });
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
    if (room.isCreator) {
      sendToConnections(session, { type: 'cursor', cursor });
    } else {
      session.hostConnection.send({ type: 'cursor', cursor });
    }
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

  session.pendingSaves.forEach(pending => {
    window.clearTimeout(pending.timeout);
    pending.reject(new Error('The collaboration server was closed.'));
  });
  session.pendingSaves.clear();

  session.peer.destroy();
  return Promise.resolve();
}
