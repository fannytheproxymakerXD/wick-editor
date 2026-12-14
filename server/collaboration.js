const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');
const { WebSocketServer } = WebSocket;

const MAX_MEMBERS = 5;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const ROOM_PATH = '/collaboration';

function getRoomKey(name) {
  return crypto.createHash('sha256').update(name.trim().toLowerCase()).digest('hex');
}

function passwordDigest(password) {
  return crypto.createHash('sha256').update(password).digest();
}

function passwordsMatch(expected, actual) {
  const actualDigest = passwordDigest(actual);
  return crypto.timingSafeEqual(expected, actualDigest);
}

function getPublicMember(member) {
  return {
    memberId: member.memberId,
    displayName: member.displayName,
    color: member.color,
  };
}

function createCollaborationServer(options = {}) {
  const rooms = new Map();
  const allowedOrigins = options.allowedOrigins || (
    process.env.COLLABORATION_ALLOWED_ORIGINS
      ? process.env.COLLABORATION_ALLOWED_ORIGINS.split(',').map(origin => origin.trim())
      : null
  );
  const httpServer = http.createServer((request, response) => {
    const requestUrl = new URL(request.url, 'http://localhost');
    if (request.method === 'GET' && requestUrl.pathname === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    response.writeHead(404);
    response.end();
  });
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
  });

  function send(client, message) {
    const socket = client.socket || client;
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  function sendError(client, message, requestId) {
    const error = { type: 'error', message };
    if (requestId !== undefined) {
      error.requestId = requestId;
    }
    send(client, error);
  }

  function getRoomMembers(room) {
    return Array.from(room.members.values(), getPublicMember);
  }

  function broadcastMembers(room) {
    const message = { type: 'members', members: getRoomMembers(room) };
    room.members.forEach(member => send(member.socket, message));
  }

  function removeClient(client) {
    if (!client.roomKey) {
      return;
    }
    const room = rooms.get(client.roomKey);
    client.roomKey = null;
    if (!room || !room.members.has(client.memberId)) {
      return;
    }
    room.members.delete(client.memberId);

    if (client.memberId === room.ownerId) {
      rooms.delete(room.key);
      room.members.forEach(member => {
        send(member.socket, { type: 'room_closed', message: 'The server creator left.' });
        member.socket.close(1001, 'Server creator left');
        member.client.roomKey = null;
      });
      room.members.clear();
      return;
    }

    broadcastMembers(room);
  }

  function validateIdentity(message) {
    return typeof message.name === 'string' &&
      message.name.trim().length > 0 &&
      message.name.trim().length <= 48 &&
      typeof message.password === 'string' &&
      message.password.length > 0 &&
      message.password.length <= 128 &&
      typeof message.displayName === 'string' &&
      message.displayName.trim().length > 0 &&
      message.displayName.trim().length <= 32 &&
      typeof message.color === 'string' &&
      /^#[0-9a-f]{6}$/i.test(message.color);
  }

  function createRoom(client, message) {
    if (!validateIdentity(message)) {
      sendError(client, 'Enter a valid server name, password, display name, and cursor color.');
      return;
    }

    const key = getRoomKey(message.name);
    if (rooms.has(key)) {
      sendError(client, 'A server with that name already exists.');
      return;
    }

    const member = {
      memberId: crypto.randomUUID(),
      displayName: message.displayName.trim(),
      color: message.color,
      socket: client.socket,
      client,
    };
    const room = {
      key,
      id: key,
      ownerId: member.memberId,
      password: passwordDigest(message.password),
      members: new Map([[member.memberId, member]]),
      revision: 0,
      projectFile: null,
    };
    rooms.set(key, room);
    client.roomKey = key;
    client.memberId = member.memberId;
    client.displayName = member.displayName;
    client.color = member.color;

    send(client, {
      type: 'created',
      roomId: room.id,
      memberId: member.memberId,
      members: getRoomMembers(room),
      revision: room.revision,
      projectFile: room.projectFile,
    });
  }

  function joinRoom(client, message) {
    if (!validateIdentity(message)) {
      sendError(client, 'Enter a valid server name, password, display name, and cursor color.');
      return;
    }

    const key = getRoomKey(message.name);
    const room = rooms.get(key);
    if (!room || !passwordsMatch(room.password, message.password)) {
      sendError(client, 'Server not found or password is incorrect.');
      return;
    }
    if (room.members.size >= MAX_MEMBERS) {
      sendError(client, 'This server is full (maximum 5 animators).');
      return;
    }

    const member = {
      memberId: crypto.randomUUID(),
      displayName: message.displayName.trim(),
      color: message.color,
      socket: client.socket,
      client,
    };
    room.members.set(member.memberId, member);
    client.roomKey = key;
    client.memberId = member.memberId;
    client.displayName = member.displayName;
    client.color = member.color;

    send(client, {
      type: 'joined',
      roomId: room.id,
      memberId: member.memberId,
      members: getRoomMembers(room),
      revision: room.revision,
      projectFile: room.projectFile,
    });
    broadcastMembers(room);
  }

  function handleRoomMessage(client, room, message) {
    if (message.type === 'project_update') {
      if (typeof message.projectFile !== 'string') {
        sendError(client, 'The shared animation data is invalid.', message.requestId);
        return;
      }

      room.projectFile = message.projectFile;
      room.revision += 1;
      const update = {
        type: 'project_update',
        projectFile: room.projectFile,
        revision: room.revision,
      };
      room.members.forEach(member => {
        if (member.socket !== client.socket) {
          send(member.socket, update);
        }
      });
      send(client, {
        type: 'project_ack',
        requestId: message.requestId,
        revision: room.revision,
      });
    } else if (message.type === 'cursor') {
      const cursor = message.cursor;
      if (!cursor || !Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) {
        return;
      }
      const update = {
        type: 'cursor',
        cursor: {
          memberId: client.memberId,
          displayName: client.displayName,
          color: client.color,
          x: cursor.x,
          y: cursor.y,
        },
      };
      room.members.forEach(member => {
        if (member.socket !== client) {
          send(member.socket, update);
        }
      });
    } else if (message.type === 'leave') {
      removeClient(client);
      client.socket.close(1000, 'Left room');
    } else {
      sendError(client, 'Unknown collaboration message.');
    }
  }

  webSocketServer.on('connection', socket => {
    const client = {
      socket,
      roomKey: null,
      memberId: null,
      displayName: null,
      color: null,
    };

    socket.on('message', data => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch (error) {
        sendError(socket, 'The collaboration message is invalid.');
        return;
      }
      if (!message || typeof message !== 'object') {
        sendError(socket, 'The collaboration message is invalid.');
        return;
      }

      if (client.roomKey) {
        const room = rooms.get(client.roomKey);
        if (room) {
          handleRoomMessage(client, room, message);
        }
      } else if (message.type === 'create') {
        createRoom(client, message);
      } else if (message.type === 'join') {
        joinRoom(client, message);
      } else {
        sendError(socket, 'Create or join a server before sending collaboration messages.');
      }
    });

    socket.on('close', () => removeClient(client));
    socket.on('error', error => {
      console.error('Collaboration WebSocket error:', error.message);
    });
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const requestUrl = new URL(request.url, 'http://localhost');
    const origin = request.headers.origin;
    if (requestUrl.pathname !== ROOM_PATH ||
        (allowedOrigins && !allowedOrigins.includes(origin))) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    webSocketServer.handleUpgrade(request, socket, head, webSocket => {
      webSocketServer.emit('connection', webSocket, request);
    });
  });

  return httpServer;
}

if (require.main === module) {
  const port = Number(process.env.COLLABORATION_PORT || process.env.PORT || 3001);
  const host = process.env.COLLABORATION_HOST || '0.0.0.0';
  const server = createCollaborationServer();
  server.listen(port, host, () => {
    console.log(`Wick collaboration relay listening on ${host}:${port}`);
  });
  server.on('error', error => {
    console.error('Could not start the Wick collaboration relay:', error);
    process.exitCode = 1;
  });
}

module.exports = { createCollaborationServer };
